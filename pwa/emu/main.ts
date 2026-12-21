// x2heart-emu: a Polar H10 emulator for a Mac.  It plays a generated workout
// or an ACTES recording through the emulated strap (src/strap/emu.ts) on the
// real clock and serves its bytes as a BLE heart-rate peripheral (serve.ts,
// bleno.ts), which #/sensor in a phone's browser connects to.  --dry prints
// the notifications instead, with no Bluetooth.
import { parseArgs } from 'node:util'
import { RandomWorkout, WorkoutSource, type BeatSource } from '../src/strap/beats.ts'
import { realClock } from '../src/strap/clock.ts'
import { EmuStrap } from '../src/strap/emu.ts'
import { ACTES_CREDIT, ACTES_TESTS, BeatsSource, CacheDir, LoadActesCsv, ParseActes } from './actes.ts'
import { DryRadio, Peripheral, type Radio } from './serve.ts'

const USAGE = `usage: x2heart-emu [options]
Emulate a Polar H10 heart-rate strap over Bluetooth, for #/sensor on a phone.

options:
  --source <s>     gen:<seed>: a generated interval workout of 16-80 minutes (gen:1);
                   actes:<1-${ACTES_TESTS}>: an ACTES cycle-ergometer test to exhaustion,
                   16-28 minutes, fetched from PhysioNet into the cache on first use
  --loop           start again when the workout ends (gen: with the next seed)
  --name <name>    the advertised name ("Polar H10 EMU01")
  --drops <n>      random drops in an hour: the strap goes out of reach for 2-20 s (0)
  --rest <bpm>     gen: heart rate at rest (60)
  --max <bpm>      gen: max heart rate (180)
  --battery <pct>  charge at the start (100)
  --cache <dir>    where the ACTES file goes (${CacheDir()})
  --dry            no Bluetooth: print each notification, its bytes and what they say
  --help           print this text

keys: d drops the link for 8 s, c takes the skin contact off or gives it back, q quits.

prerequisites on the Mac: Node 20 or newer; allow the terminal app Bluetooth access when
macOS asks (System Settings > Privacy & Security > Bluetooth).`

type Opts = {
  source: string
  loop: boolean
  name: string
  drops: number
  rest: number
  max: number
  battery: number
  cache: string
  dry: boolean
}

function ParseOpts(argv: string[]): Opts | null {
  const { values } = parseArgs({
    args: argv,
    options: {
      source: { type: 'string', default: 'gen:1' },
      loop: { type: 'boolean', default: false },
      name: { type: 'string', default: 'Polar H10 EMU01' },
      drops: { type: 'string', default: '0' },
      rest: { type: 'string', default: '60' },
      max: { type: 'string', default: '180' },
      battery: { type: 'string', default: '100' },
      cache: { type: 'string', default: CacheDir() },
      dry: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })
  if (values.help) {
    return null
  }
  const num = (k: string, v: string) => {
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`--${k}: not a number: ${v}`)
    }
    return n
  }
  return {
    source: values.source,
    loop: values.loop,
    name: values.name,
    drops: num('drops', values.drops),
    rest: num('rest', values.rest),
    max: num('max', values.max),
    battery: num('battery', values.battery),
    cache: values.cache,
    dry: values.dry,
  }
}

// The beat source --source names, and a line that tells what it plays.
async function Source(o: Opts, log: (s: string) => void): Promise<{ src: BeatSource; what: string }> {
  const m = /^(gen|actes):(\d+)$/.exec(o.source)
  if (!m) {
    throw new Error(`--source: gen:<seed> or actes:<1-${ACTES_TESTS}>, not ${o.source}`)
  }
  const n = Number(m[2])
  if (m[1] === 'gen') {
    if (!(o.rest > 0 && o.rest < o.max)) {
      throw new Error('--rest must lie below --max')
    }
    let seed = n
    const make = () => new WorkoutSource({ seed, restBpm: o.rest, maxBpm: o.max, profile: RandomWorkout(seed) })
    let cur = make()
    const src: BeatSource = {
      next() {
        let b = cur.next()
        if (!b && o.loop) {
          seed++
          log(`source: the workout ended; gen:${seed} starts`)
          cur = make()
          b = cur.next()
        }
        return b
      },
    }
    const min = Math.round(RandomWorkout(n).reduce((s, g) => s + g.sec, 0) / 60)
    return { src, what: `gen:${n}, a generated workout of ${min} min, heart rate ${o.rest}-${o.max}` }
  }
  if (n < 1 || n > ACTES_TESTS) {
    throw new Error(`--source: ACTES holds tests 1-${ACTES_TESTS}`)
  }
  const beats = ParseActes(await LoadActesCsv(o.cache, log), n)
  const min = Math.round(beats.reduce((s, b) => s + b.rrMs, 0) / 60000)
  log(ACTES_CREDIT)
  return { src: BeatsSource(beats, o.loop), what: `actes:${n}, ${beats.length} beats over ${min} min` }
}

async function Main(): Promise<void> {
  const o = ParseOpts(process.argv.slice(2))
  if (!o) {
    console.log(USAGE)
    return
  }
  const log = (s: string) => console.log(s)
  const { src, what } = await Source(o, log)
  let ended = false
  const watched: BeatSource = {
    next() {
      const b = src.next()
      ended ||= b === null
      return b
    },
  }
  const strap = new EmuStrap({ clock: realClock, source: watched, battery: o.battery, dev: o.name })
  let radio: Radio
  if (o.dry) {
    radio = new DryRadio(realClock, log)
  } else {
    const { BlenoRadio } = await import('./bleno.ts')
    radio = new BlenoRadio(log)
  }
  const per = new Peripheral({ strap, radio, clock: realClock, name: o.name, log, battery: o.battery, dropsPerHour: o.drops })
  log(`x2heart-emu: ${what}`)
  let quitting = false
  const quit = async (code = 0) => {
    if (!quitting) {
      quitting = true
      await per.stop().catch(() => {})
      process.stdin.setRawMode?.(false)
      process.exit(code)
    }
  }
  process.on('SIGINT', () => void quit())
  process.on('SIGTERM', () => void quit())
  await per.start()
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (k: string) => {
      if (k === 'q' || k === '\u0003') {
        void quit()
      } else if (k === 'd') {
        per.drop(8000)
      } else if (k === 'c') {
        log(`contact: ${per.toggleContact() ? 'on, as the source plays it' : 'off'}`)
      }
    })
    log('keys: d drops the link for 8 s, c toggles skin contact, q quits')
  }
  const timer = setInterval(() => {
    if (ended) {
      clearInterval(timer)
      log('x2heart-emu: the workout ended')
      setTimeout(() => void quit(), 1500)
    }
  }, 1000)
}

Main().catch((e) => {
  console.error(`x2heart-emu: ${(e as Error).message}`)
  process.exit(1)
})
