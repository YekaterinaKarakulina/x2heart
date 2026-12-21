// The checks of the strap emulator for the Mac: pnpm test:emu runs them under
// node --test.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { RecordingSource } from '../src/strap/beats.ts'
import { SimClock } from '../src/strap/clock.ts'
import { EmuStrap } from '../src/strap/emu.ts'
import { ParseHrm, type Hrm } from '../src/strap/parse.ts'
import { Rand } from '../src/strap/rand.ts'
import { ACTES_URL, BeatsSource, GAP_MS, LoadActesCsv, ParseActes } from './actes.ts'
import { BAT, HRM, Peripheral, type Radio, type RadioHandlers } from './serve.ts'

// The RR in ms that a beat of rrMs reaches the parser as, through 1/1024 s.
function OnWire(rrMs: number): number {
  return Math.round((Math.round((rrMs * 1024) / 1000) * 1000) / 1024)
}

// A radio that logs what the peripheral puts on the air, with a central the
// test drives through the handlers.
class LogRadio implements Radio {
  h!: RadioHandlers
  advertising = false
  hrm: { t: number; m: Hrm }[] = []
  battery: number[] = []
  private clock: SimClock
  constructor(clock: SimClock) {
    this.clock = clock
  }
  async start(h: RadioHandlers): Promise<void> {
    this.h = h
  }
  async up(): Promise<void> {
    this.advertising = true
  }
  async down(): Promise<void> {
    this.advertising = false
  }
  notify(char: string, v: Uint8Array): void {
    if (char === HRM) {
      this.hrm.push({ t: this.clock.now(), m: ParseHrm(new DataView(v.buffer, v.byteOffset, v.byteLength)) })
    } else if (char === BAT) {
      this.battery.push(v[0])
    }
  }
  async stop(): Promise<void> {}
}

async function Setup(rr: number[]) {
  const clock = new SimClock()
  const radio = new LogRadio(clock)
  const strap = new EmuStrap({ clock, source: RecordingSource(rr), battery: 90 })
  const logs: string[] = []
  const per = new Peripheral({ strap, radio, clock, name: 'Polar H10 EMU01', log: (s) => logs.push(s), battery: 90 })
  await per.start()
  return { clock, radio, per, logs }
}

test('the 0x2A37 bytes of the peripheral parse into the source', async () => {
  const r = new Rand(7)
  const rr = Array.from({ length: 400 }, () => r.range(400, 1100))
  const { clock, radio } = await Setup(rr)
  // 1. Check that the radio advertises and sends nothing before a central subscribes.
  assert.equal(radio.advertising, true)
  await clock.run(5000)
  assert.equal(radio.hrm.length, 0)
  // 2. Subscribe a central to 0x2A37 and 0x2A19, as Bluefy does at connect, and play the rest;
  //    the beats of the first 5 s, before the central came, are lost.
  let skip = 0
  for (let acc = rr[0]; acc <= 5000; acc += rr[++skip]) {}
  radio.h.subscribe(HRM)
  radio.h.subscribe(BAT)
  await clock.run(400 * 1100)
  // 3. Check that each RR after the subscribe reached the central once, in order, through 1/1024 s.
  const got = radio.hrm.flatMap((x) => x.m.rrMs)
  assert.deepEqual(got, rr.slice(skip).map(OnWire))
  // 4. Check that each notification carries contact and a heart rate within the RRs' range.
  for (const { m } of radio.hrm.filter((x) => x.m.rrMs.length)) {
    assert.equal(m.contact, true)
    assert.ok(m.bpm >= 54 && m.bpm <= 150, `bpm ${m.bpm}`)
  }
  // 5. Check that a read of 0x2A19 gave the battery the strap sent.
  assert.deepEqual(radio.battery.slice(0, 1), [90])
  assert.equal(radio.h.battery(), 90)
})

test('contact off sends heart rate 0 with no RR, and a drop silences the strap', async () => {
  const { clock, radio, per } = await Setup(Array.from({ length: 300 }, () => 800))
  radio.h.subscribe(HRM)
  await clock.run(10000)
  // 1. Take the contact off; check that the notifications carry no contact, heart rate 0 and no RR.
  assert.equal(per.toggleContact(), false)
  const n0 = radio.hrm.length
  await clock.run(5000)
  const off = radio.hrm.slice(n0 + 1)
  assert.ok(off.length >= 3)
  for (const { m } of off) {
    assert.deepEqual(m, { bpm: 0, rrMs: [], contact: false })
  }
  // 2. Give the contact back; check that heart rate 75 and RR 800 return.
  assert.equal(per.toggleContact(), true)
  await clock.run(10000)
  assert.deepEqual(radio.hrm.at(-1)!.m.contact, true)
  assert.equal(radio.hrm.at(-1)!.m.bpm, 75)
  // 3. Drop for 8 s; check that the radio stops advertising and nothing is sent meanwhile.
  per.drop(8000)
  assert.equal(radio.advertising, false)
  const n1 = radio.hrm.length
  await clock.run(7000)
  assert.equal(radio.hrm.length, n1)
  // 4. Check that after the drop the radio advertises and the subscribed central hears the strap again.
  await clock.run(5000)
  assert.equal(radio.advertising, true)
  assert.ok(radio.hrm.length > n1)
  assert.equal(radio.hrm.at(-1)!.m.bpm, 75)
})

const FIXTURE = `ID,time,RR,VO2,power
1,-130.84,672,0.302007609,0
1,-130.168,672,0.302007609,0
1,-129.5,,0.31,0
2,-100.0,700,0.3,0
2,-99.3,,0.3,0
2,-98.6,710,0.3,0
2,-90,7000,0.3,0
2,-89.3,690,0.3,0
`

test('the ACTES loader reads a test and skips empty rows', async () => {
  // 1. Check that test 2 gives its four RRs, with the 7 s gap as a beat with no contact.
  assert.deepEqual(ParseActes(FIXTURE, 2), [
    { rrMs: 700, contact: true },
    { rrMs: 710, contact: true },
    { rrMs: 7000, contact: false },
    { rrMs: 690, contact: true },
  ])
  assert.ok(7000 > GAP_MS)
  // 2. Check that test 1 skips its empty row, and an absent test gives no beat.
  assert.equal(ParseActes(FIXTURE, 1).length, 2)
  assert.equal(ParseActes(FIXTURE, 18).length, 0)
  // 3. Check that BeatsSource ends, and with loop starts again.
  const once = BeatsSource(ParseActes(FIXTURE, 1))
  assert.deepEqual([once.next()?.rrMs, once.next()?.rrMs, once.next()], [672, 672, null])
  const loop = BeatsSource(ParseActes(FIXTURE, 1), true)
  assert.deepEqual([loop.next(), loop.next(), loop.next()].map((b) => b?.rrMs), [672, 672, 672])
  // 4. Check that the first load fetches the file into the cache and the second reads the cache.
  const dir = mkdtempSync(join(tmpdir(), 'x2heart-emu-'))
  try {
    let fetched = 0
    const fake = (async (url: string) => {
      assert.equal(url, ACTES_URL)
      fetched++
      return new Response(FIXTURE)
    }) as typeof fetch
    assert.equal(await LoadActesCsv(join(dir, 'c'), () => {}, fake), FIXTURE)
    assert.equal(await LoadActesCsv(join(dir, 'c'), () => {}, fake), FIXTURE)
    assert.equal(fetched, 1)
  } finally {
    rmSync(dir, { recursive: true })
  }
})
