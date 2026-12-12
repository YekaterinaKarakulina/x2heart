// The beat sources an emulated strap plays: the RR intervals of a recording,
// or a generated workout.
import { Defined } from './opts.ts'
import { Rand } from './rand.ts'

// One heartbeat:
// - rrMs: the time since the beat before, in milliseconds;
// - contact: the strap touched the skin at the beat;
// - kind: premature for an early beat, pause for the compensatory pause after
//   it, absent for a sinus beat.
export type Beat = { rrMs: number; contact: boolean; kind?: 'premature' | 'pause' }

export interface BeatSource {
  // The next beat, or null when the workout ended.
  next(): Beat | null
}

// Play the RR intervals of a recording, each with skin contact.
export function RecordingSource(rrMs: readonly number[]): BeatSource {
  let i = 0
  return { next: () => (i < rrMs.length ? { rrMs: rrMs[i++], contact: true } : null) }
}

// A stretch of a workout: the load goes from `from` to `to` over sec seconds;
// load 0 holds the heart rate at rest, load 1 at max.
export type Segment = { sec: number; from: number; to: number }

// A 52-minute interval workout: a 10-minute warm-up, six rounds of 3 minutes
// hard and 2 minutes easy, 5 minutes steady and a 7-minute cool-down.
export function DefaultWorkout(): Segment[] {
  const ret: Segment[] = [{ sec: 600, from: 0.15, to: 0.5 }]
  for (let i = 0; i < 6; i++) {
    ret.push({ sec: 180, from: 0.85, to: 0.85 }, { sec: 120, from: 0.4, to: 0.4 })
  }
  ret.push({ sec: 300, from: 0.6, to: 0.6 }, { sec: 420, from: 0.5, to: 0.1 })
  return ret
}

// A workout of the shape of DefaultWorkout whose length, rounds and loads the
// seed varies, so the members of a simulated gym differ.
export function RandomWorkout(seed: number): Segment[] {
  const r = new Rand(seed)
  const hard = r.range(0.7, 0.95)
  const easy = r.range(0.3, 0.5)
  const ret: Segment[] = [{ sec: Math.round(r.range(300, 900)), from: r.range(0.05, 0.2), to: r.range(0.4, 0.55) }]
  const rounds = 3 + Math.floor(r.range(0, 6))
  for (let i = 0; i < rounds; i++) {
    ret.push({ sec: Math.round(r.range(60, 240)), from: hard, to: hard }, { sec: Math.round(r.range(60, 180)), from: easy, to: easy })
  }
  ret.push({ sec: Math.round(r.range(300, 600)), from: easy, to: 0.05 })
  return ret
}

// The options of a generated workout; each has a default.
export type WorkoutOpts = {
  seed?: number
  restBpm?: number // 60: the member's heart rate at rest
  maxBpm?: number // 180: the member's max heart rate
  profile?: Segment[] // DefaultWorkout()
  lagSec?: number // 30: the time constant of the heart rate following the load
  sdMs?: number // 30: the beat-to-beat deviation of RR at rest; it shrinks to a tenth at max
  rsa?: number // 0.04: the swing of RR with breathing at rest, as a fraction of RR; it shrinks to zero at max
  premature?: number // 0.001: the share of beats that come early
  coupling?: number // 0.6: the RR of a premature beat, as a fraction of the sinus RR
  contactLossPerHour?: number // 1: the stretches of lost skin contact in an hour
  contactLossSec?: [number, number] // [5, 30]: the range of their length
}

// A generated workout.  The heart rate follows the load of the profile with a
// lag; each sinus RR is 60/HR seconds with breathing swing and noise, held
// between the RR of max and of rest; a premature beat comes at the coupling
// fraction of the sinus RR, and the pause after it makes the pair two sinus
// RRs long.
export class WorkoutSource implements BeatSource {
  readonly restBpm: number
  readonly maxBpm: number
  // The sinus heart rate at the last beat, between restBpm and maxBpm.
  hr: number
  // The milliseconds since the workout started, at the last beat.
  t = 0
  private r: Rand
  private o: Required<WorkoutOpts>
  private end: number
  private pause = 0
  private contactBeg: number
  private contactEnd = 0

  constructor(opts: WorkoutOpts = {}) {
    this.o = {
      seed: 1,
      restBpm: 60,
      maxBpm: 180,
      profile: DefaultWorkout(),
      lagSec: 30,
      sdMs: 30,
      rsa: 0.04,
      premature: 0.001,
      coupling: 0.6,
      contactLossPerHour: 1,
      contactLossSec: [5, 30],
      ...Defined(opts),
    }
    this.restBpm = this.o.restBpm
    this.maxBpm = this.o.maxBpm
    this.hr = this.restBpm
    this.r = new Rand(this.o.seed)
    this.end = this.o.profile.reduce((s, g) => s + g.sec * 1000, 0)
    this.contactBeg = this.r.wait(this.o.contactLossPerHour / 3600000)
  }

  // The load at ms since the start.
  load(ms: number): number {
    let beg = 0
    for (const g of this.o.profile) {
      if (ms < beg + g.sec * 1000) {
        return g.from + ((g.to - g.from) * (ms - beg)) / (g.sec * 1000)
      }
      beg += g.sec * 1000
    }
    return 0
  }

  next(): Beat | null {
    if (this.t >= this.end) {
      return null
    }
    const o = this.o
    let rr: number
    let kind: Beat['kind']
    if (this.pause > 0) {
      rr = this.pause
      kind = 'pause'
      this.pause = 0
    } else {
      const sinus = this.Sinus()
      if (this.r.chance(o.premature)) {
        rr = sinus * o.coupling
        kind = 'premature'
        this.pause = 2 * sinus - rr
      } else {
        rr = sinus
      }
    }
    this.t += rr
    if (this.t >= this.contactBeg) {
      this.contactEnd = this.contactBeg + this.r.range(o.contactLossSec[0], o.contactLossSec[1]) * 1000
      this.contactBeg = this.contactEnd + this.r.wait(o.contactLossPerHour / 3600000)
    }
    const ret: Beat = { rrMs: rr, contact: this.t >= this.contactEnd }
    if (kind) {
      ret.kind = kind
    }
    return ret
  }

  // Move the heart rate one beat toward the load and return the sinus RR.
  private Sinus(): number {
    const o = this.o
    const span = this.maxBpm - this.restBpm
    const target = this.restBpm + span * Math.min(1, Math.max(0, this.load(this.t)))
    const dt = 60 / this.hr
    this.hr += (target - this.hr) * (1 - Math.exp(-dt / o.lagSec))
    const rel = (this.hr - this.restBpm) / span
    const breath = (2 * Math.PI * this.t) / (4000 - 2000 * rel)
    let rr = (60000 / this.hr) * (1 + o.rsa * (1 - rel) * Math.sin(breath))
    rr += this.r.normal() * o.sdMs * (1 - 0.9 * rel)
    return Math.min(60000 / this.restBpm, Math.max(60000 / this.maxBpm, rr))
  }
}
