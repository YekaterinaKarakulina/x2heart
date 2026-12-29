// The member's progress (docs/design.md, section 10, item 5): the weekly
// load of /home/<u>/heart/load, which the userproc trimp writes one record a
// workout, and the workouts per week and the heart-rate recovery of the
// member's summary stream.  Days are UTC calendar days, as trimp's are.
import type { Client } from '../../lib_x2cli/client'
import { Follow, type FollowStatus } from './follow.ts'
import type { WorkoutSum } from './summary.ts'

// The records of summary and load read back at the start: 90 days of 11
// workouts a day.
export const PROGRESS_BACK = 1000n
// The days of the weekly load and of the long recovery span.
export const SPAN_DAYS = 90
// The days of the short recovery span.
export const SHORT_DAYS = 30
// The spans of 7 days of the workouts per week.
export const WEEKS = 13

const DAY_MS = 24 * 3600 * 1000

// One record of the load stream: the TRIMP of day DAY so far and of the day
// and the 6 days before it, after the summary of workout SESS.
export type LoadRec = { sess: string; day: string; trimp: number; trimp7d: number }

// The load record of R, or null when R is none.
export function LoadOf(r: Record<string, unknown>): LoadRec | null {
  const { sess, day, trimp, trimp_7d } = r
  if (typeof sess !== 'string' || typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || !Fin(trimp) || !Fin(trimp_7d)) {
    return null
  }
  return { sess, day, trimp, trimp7d: trimp_7d }
}

// The UTC day of time T in milliseconds, as "2026-12-29".
export function DayOf(t: number): string {
  return new Date(t).toISOString().slice(0, 10)
}

// The day N days after day DAY.
export function DayAdd(day: string, n: number): string {
  return DayOf(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS)
}

// One day of the weekly load: the TRIMP of the day and the 6 days before
// it; REC says a load record of the day gave it, else the daily totals did.
export type LoadDay = { day: string; trimp7d: number; rec: boolean }

// The weekly load of each of the N days that end on day TODAY, oldest first,
// from the load records LOADS in stream order: the trimp_7d of a day's last
// record, else the sum of the daily trimp of the day's 7 days.
export function WeeklyLoad(loads: LoadRec[], today: string, n = SPAN_DAYS): LoadDay[] {
  const last = new Map<string, LoadRec>()
  for (const r of loads) {
    last.set(r.day, r)
  }
  const out: LoadDay[] = []
  for (let i = n - 1; i >= 0; i--) {
    const day = DayAdd(today, -i)
    const r = last.get(day)
    let sum = 0
    for (let k = 0; k < 7 && !r; k++) {
      sum += last.get(DayAdd(day, -k))?.trimp ?? 0
    }
    out.push({ day, trimp7d: r ? r.trimp7d : sum, rec: !!r })
  }
  return out
}

// The workouts of one span of 7 days, which ends on day END.
export type WeekCount = { beg: string; end: string; n: number }

// The workouts of WORKOUTS that began in each of the N spans of 7 days that
// end on day TODAY, oldest first.
export function WeekCounts(workouts: WorkoutSum[], today: string, n = WEEKS): WeekCount[] {
  const out: WeekCount[] = []
  for (let i = n - 1; i >= 0; i--) {
    const end = DayAdd(today, -7 * i)
    const beg = DayAdd(end, -6)
    out.push({ beg, end, n: workouts.filter((w) => DayOf(w.beg) >= beg && DayOf(w.beg) <= end).length })
  }
  return out
}

// The heart-rate recovery of a span: the workouts with a drop, the median
// drop, and the count of workouts with no recovery measured.
export type RecoverySpan = { days: number; drops: { sess: string; beg: number; drop: number }[]; median: number | null; noDrop: number }

// The recovery of the workouts of WORKOUTS that began in the DAYS days
// before time NOW, oldest first.
export function Recovery(workouts: WorkoutSum[], now: number, days: number): RecoverySpan {
  const shown = workouts.filter((w) => w.beg >= now - days * DAY_MS && w.beg <= now).sort((a, b) => a.beg - b.beg)
  const drops = shown.flatMap((w) => (w.drop60s === null ? [] : [{ sess: w.sess, beg: w.beg, drop: w.drop60s }]))
  return { days, drops, median: Median(drops.map((d) => d.drop)), noDrop: shown.length - drops.length }
}

// The median of XS, or null when XS is empty.
export function Median(xs: number[]): number | null {
  if (!xs.length) {
    return null
  }
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

// The load records of USER's load stream on CLIENT from the last
// PROGRESS_BACK records on, in stream order; CHANGE hears each change.  A
// record with the sess of one held replaces it in its place.
export class MemberLoad {
  private bySess = new Map<string, LoadRec>()
  private follow: Follow

  constructor(client: Client, home: string, user: string, change: () => void) {
    this.follow = new Follow(
      client,
      `${home}/${user}/heart/load`,
      PROGRESS_BACK,
      (r) => {
        const l = LoadOf(r)
        if (l) {
          this.bySess.set(l.sess, l)
          change()
        }
      },
      change,
    )
  }

  get loads(): LoadRec[] {
    return [...this.bySess.values()]
  }

  get status(): FollowStatus {
    return this.follow.status
  }

  stop(): void {
    this.follow.stop()
  }
}

function Fin(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x)
}
