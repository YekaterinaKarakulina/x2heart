// The emulated strap: a Polar H10 under the Bluetooth Heart Rate Service, as
// Web Bluetooth would deliver it.  It plays a beat source on a clock and sends
// the bytes a real strap sends:
// - every notifyMs a Heart Rate Measurement (0x2A37): the flags, the heart
//   rate, the contact bits and the RR intervals of the beats since the last
//   notification, in 1/1024 s;
// - Battery Level (0x2A19) after each connect and when the percent drops;
// - a disconnected event when the caller or the seeded drop schedule takes
//   the strap out of reach; connect() rejects until the drop ends.
// The beats the strap measures while the link is down are lost, as on a real
// H10.  The strap powers off when the source ends or the battery runs out.
// Assumption: with no skin contact the strap sends heart rate 0 and the
// contact-detected bit clear.
import type { BeatSource } from './beats.ts'
import type { Clock } from './clock.ts'
import { Defined } from './opts.ts'
import { Rand } from './rand.ts'
import { BATTERY_UUID, HRM_UUID, type Strap, type StrapEvent } from './strap.ts'

// The options of an emulated strap; each but clock and source has a default.
export type EmuOpts = {
  clock: Clock
  source: BeatSource
  dev?: string // polar-h10:EMU001
  seed?: number // 1: the seed of the drop schedule
  battery?: number // 100: the charge at power on, in percent
  drainPerHour?: number // 0.25: the charge the strap spends in an hour, in percent
  dropsPerHour?: number // 0: the random drops of the link in an hour
  dropSec?: [number, number] // [2, 20]: the range of their length
  notifyMs?: number // 1000: the period of Heart Rate Measurement
  bpmBeats?: number // 5: the heart rate is that of the median RR of this many last beats
}

type Link = 'idle' | 'up' | 'out' | 'off'

// The most RR intervals one notification of 20 bytes carries.
const MAX_RR = 8

export class EmuStrap implements Strap {
  readonly dev: string
  private clock: Clock
  private source: BeatSource
  private o: Required<Omit<EmuOpts, 'clock' | 'source' | 'dev'>>
  private r: Rand
  private fns = new Set<(ev: StrapEvent) => void>()
  private link: Link = 'idle'
  private outEnd = 0
  private beatT: number // the time of the next beat
  private beat: ReturnType<BeatSource['next']>
  private contact = true // the contact at the last beat
  private forced: boolean | null = null
  private pending: number[] = [] // the RRs of the next notification, in 1/1024 s
  private history: number[] = [] // the last RRs with contact, in ms
  private battery: number
  private tickStop: (() => void) | null = null
  private dropStop: (() => void) | null = null

  constructor(opts: EmuOpts) {
    this.clock = opts.clock
    this.source = opts.source
    this.dev = opts.dev ?? 'polar-h10:EMU001'
    this.o = {
      seed: 1,
      battery: 100,
      drainPerHour: 0.25,
      dropsPerHour: 0,
      dropSec: [2, 20],
      notifyMs: 1000,
      bpmBeats: 5,
      ...Defined(opts),
    }
    this.r = new Rand(this.o.seed)
    this.battery = this.o.battery
    this.beat = this.source.next()
    this.beatT = this.clock.now() + (this.beat?.rrMs ?? 0)
    this.Tick()
    this.ScheduleDrop()
  }

  async connect(): Promise<void> {
    if (this.link === 'off' || this.link === 'out') {
      throw new Error(`${this.dev}: out of reach`)
    }
    if (this.link === 'up') {
      return
    }
    this.Consume()
    this.link = 'up'
    this.Emit({ kind: 'connected', t: this.clock.now() })
    this.SendBattery()
  }

  disconnect(): void {
    if (this.link === 'up') {
      this.Down('idle')
    }
  }

  on(fn: (ev: StrapEvent) => void): () => void {
    this.fns.add(fn)
    return () => this.fns.delete(fn)
  }

  // Take the strap out of reach for ms: the link drops and connect() rejects
  // until then.
  drop(ms: number): void {
    if (this.link !== 'off') {
      this.outEnd = Math.max(this.outEnd, this.clock.now() + ms)
      this.Down('out')
      this.clock.after(ms, () => {
        if (this.link === 'out' && this.clock.now() >= this.outEnd) {
          this.link = 'idle'
        }
      })
    }
  }

  // Force the skin contact, or with null follow the beat source again.
  setContact(contact: boolean | null): void {
    this.forced = contact
  }

  // Stop the strap for good, as when it leaves the gym: the link drops and
  // connect() rejects.
  powerOff(): void {
    this.tickStop?.()
    this.dropStop?.()
    this.Down('off')
  }

  // The link is up and the strap sends.
  get up(): boolean {
    return this.link === 'up'
  }

  private Down(link: Link): void {
    const was = this.link
    this.Consume()
    this.pending = []
    this.link = link
    if (was === 'up') {
      this.Emit({ kind: 'disconnected', t: this.clock.now() })
    }
  }

  private Emit(ev: StrapEvent): void {
    for (const fn of [...this.fns]) {
      fn(ev)
    }
  }

  // Measure the beats up to now: keep their RRs for the next notification
  // when the link is up, and lose them else.
  private Consume(): void {
    const now = this.clock.now()
    while (this.beat && this.beatT <= now) {
      const contact = this.forced ?? this.beat.contact
      this.contact = contact
      if (contact) {
        this.history.push(this.beat.rrMs)
        if (this.history.length > this.o.bpmBeats) {
          this.history.shift()
        }
        if (this.link === 'up') {
          this.pending.push(Math.min(0xffff, Math.round((this.beat.rrMs * 1024) / 1000)))
        }
      }
      this.beat = this.source.next()
      this.beatT += this.beat?.rrMs ?? 0
    }
    if (this.forced !== null) {
      this.contact = this.forced
    }
  }

  private Tick(): void {
    if (this.link === 'off') {
      return
    }
    this.Consume()
    const was = Math.ceil(this.battery)
    this.battery = Math.max(0, this.battery - (this.o.drainPerHour * this.o.notifyMs) / 3600000)
    if (this.link === 'up') {
      this.SendHrm()
      if (Math.ceil(this.battery) !== was) {
        this.SendBattery()
      }
    }
    if (!this.beat || this.battery <= 0) {
      this.powerOff()
      return
    }
    this.tickStop = this.clock.after(this.o.notifyMs, () => this.Tick())
  }

  private SendHrm(): void {
    const rr = this.pending.splice(0, MAX_RR)
    const bpm = this.contact ? Bpm(this.history) : 0
    const u16 = bpm > 0xff
    const v = new DataView(new ArrayBuffer(1 + (u16 ? 2 : 1) + 2 * rr.length))
    v.setUint8(0, (u16 ? 0x01 : 0) | (this.contact ? 0x02 : 0) | 0x04 | (rr.length ? 0x10 : 0))
    let off = 1
    if (u16) {
      v.setUint16(off, bpm, true)
      off += 2
    } else {
      v.setUint8(off++, bpm)
    }
    for (const x of rr) {
      v.setUint16(off, x, true)
      off += 2
    }
    this.Emit({ kind: 'notify', t: this.clock.now(), uuid: HRM_UUID, value: v })
  }

  private SendBattery(): void {
    const v = new DataView(new ArrayBuffer(1))
    v.setUint8(0, Math.ceil(this.battery))
    this.Emit({ kind: 'notify', t: this.clock.now(), uuid: BATTERY_UUID, value: v })
  }

  private ScheduleDrop(): void {
    const wait = this.r.wait(this.o.dropsPerHour / 3600000)
    if (wait !== Infinity) {
      this.dropStop = this.clock.after(wait, () => {
        if (this.link !== 'off') {
          const [lo, hi] = this.o.dropSec
          this.drop(this.r.range(lo, hi) * 1000)
          this.ScheduleDrop()
        }
      })
    }
  }
}

// The heart rate of the median RR, 0 with no RR.
function Bpm(rrMs: number[]): number {
  if (rrMs.length === 0) {
    return 0
  }
  const s = [...rrMs].sort((a, b) => a - b)
  const m = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
  return Math.round(60000 / m)
}

