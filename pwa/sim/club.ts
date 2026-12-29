// The club's week: when each member of the pool trains, as a pure function of
// the seed, the member and the calendar, so a gym that restarts plays the same
// visits and keeps no state.
// - The club opens at --hours <open>-<close>, local time of --tz.
// - Each member trains k days a week, k of --week (2-5) around the member's
//   habit, on days the planner spreads apart, Sunday next to Monday; a visit the day after another
//   visit is easy (its loads at EASY_LOAD), so a hard workout always follows a
//   rest day.
// - A member arrives near a habitual hour, drawn once from ARRIVALS, or on some
//   visits at another hour; a visit lasts --minutes (30-80) around the
//   member's habit and ends by the close.
// - The floor target of a minute of the day is the expected number of members
//   on the floor then, over the visits of a large sample of members; the pool
//   is as large as a peak of --n members takes.
import { Rand } from '../src/strap/rand.ts'

export type ClubOpts = {
  open: number // the hour the club opens, local time
  close: number // the hour it closes
  tz: string // the time zone of the club, an IANA name
  week: [number, number] // the fewest and most visits of a member in a week
  minutes: [number, number] // the shortest and longest visit
  seed: number
}

// One visit: the member's index, the arrival (ms since the epoch), the minutes
// on the floor, and whether it is easy.
export type Visit = { member: number; t: number; min: number; easy: boolean }

// The relative number of arrivals in each local hour: a morning crowd before
// work, a lunch crowd, and the largest crowd after work.
const ARRIVALS = [1, 1, 1, 1, 1, 1, 4, 5, 3, 2, 1.5, 1.5, 2.5, 1.5, 1, 1.5, 3, 5, 5.5, 4, 2.5, 1.5, 0.5, 0.5]

// The share of a hard workout's loads an easy workout keeps.
export const EASY_LOAD = 0.7

const DAY = 86400000
const MIN = 60000

// The members of the sample the floor target counts over, and its weeks.
const SAMPLE_MEMBERS = 2000
const SAMPLE_WEEKS = 4
// The first week of the sample: one far from any week a gym plays.
const SAMPLE_WEEK0 = 3000

// A member's habits: how often, when and how long the member trains.
type Habit = { perWeek: number; minute: number; min: number }

export class Club {
  readonly o: ClubOpts
  // the expected members on the floor per member of the pool, by minute of the day
  readonly perMember: Float64Array
  private fmt: Intl.DateTimeFormat
  private habits = new Map<number, Habit>()
  private weeks = new Map<string, Visit[][]>()

  constructor(o: ClubOpts) {
    if (!(o.open >= 0 && o.open < o.close && o.close <= 24)) {
      throw new Error(`club hours ${o.open}-${o.close}: want 0 <= open < close <= 24`)
    }
    if (!(o.week[0] >= 1 && o.week[0] <= o.week[1] && o.week[1] <= 7)) {
      throw new Error(`visits a week ${o.week.join('-')}: want 1 <= fewest <= most <= 7`)
    }
    if (!(o.minutes[0] >= 5 && o.minutes[0] <= o.minutes[1] && o.minutes[1] <= (o.close - o.open) * 60)) {
      throw new Error(`visit minutes ${o.minutes.join('-')}: want 5 <= shortest <= longest <= the opening hours`)
    }
    this.o = o
    this.fmt = new Intl.DateTimeFormat('en-US', { timeZone: o.tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    this.perMember = this.Sample()
  }

  // The members of the pool a peak of N members on the floor takes.
  poolFor(n: number): number {
    return Math.max(n, Math.round(n / Math.max(...this.perMember)))
  }

  // The floor target of a pool of POOL members at time T, and by local hour of
  // the day: the mean of its minutes.
  target(pool: number, t: number): number {
    return pool * this.perMember[this.MinuteOf(t)]
  }
  hourly(pool: number): number[] {
    return Array.from({ length: 24 }, (_, h) => (pool * this.perMember.slice(h * 60, h * 60 + 60).reduce((a, b) => a + b, 0)) / 60)
  }

  // The local hour of time T, with its fraction.
  hourOf(t: number): number {
    return this.MinuteOf(t) / 60
  }

  // The local day of time T: days since 1970-01-01 of the club's calendar.
  dayOf(t: number): number {
    return Math.floor((t + this.Offset(t)) / DAY)
  }

  // The week of local DAY, Monday first, and its weekday, 0 for Monday.
  weekOf(day: number): { week: number; wday: number } {
    return { week: Math.floor((day + 3) / 7), wday: (((day + 3) % 7) + 7) % 7 }
  }

  // The visits of local DAY of the members 0..POOL-1, by arrival.
  day(day: number, pool: number): Visit[] {
    const { week, wday } = this.weekOf(day)
    const ret: Visit[] = []
    for (let i = 0; i < pool; i++) {
      ret.push(...this.Week(i, week)[wday])
    }
    return ret.sort((a, b) => a.t - b.t || a.member - b.member)
  }

  // The visits of member I in WEEK, by weekday.
  memberWeek(i: number, week: number): Visit[][] {
    return this.Week(i, week)
  }

  private Habit(i: number): Habit {
    let h = this.habits.get(i)
    if (!h) {
      const r = new Rand(this.o.seed).fork(i + 1).fork(0x636c7562)
      const [lo, hi] = this.o.week
      const [mlo, mhi] = this.o.minutes
      h = { perWeek: lo + Math.floor(r.next() * (hi - lo + 1)), minute: this.Arrival(r), min: r.range(mlo, mhi) }
      this.habits.set(i, h)
    }
    return h
  }

  // A minute of the day an arrival falls in, drawn by ARRIVALS over the
  // opening hours.
  private Arrival(r: Rand): number {
    const hours = Array.from({ length: this.o.close - this.o.open }, (_, k) => this.o.open + k)
    const sum = hours.reduce((a, h) => a + ARRIVALS[h], 0)
    let x = r.next() * sum
    for (const h of hours) {
      x -= ARRIVALS[h]
      if (x < 0) {
        return h * 60 + r.next() * 60
      }
    }
    return (this.o.close - 1) * 60
  }

  // The visits of member I in WEEK, by weekday: a visit the day after another
  // visit is easy, and the Sunday of the week before decides Monday's.
  private Week(i: number, week: number): Visit[][] {
    const w = this.Raw(i, week)
    const sunday = this.Raw(i, week - 1)[6].length > 0
    for (let d = 0; d < 7; d++) {
      for (const v of w[d]) {
        v.easy = d > 0 ? w[d - 1].length > 0 : sunday
      }
    }
    return w
  }

  // The visits of member I in WEEK, by weekday, all hard: the days come apart
  // where their number lets them.
  private Raw(i: number, week: number): Visit[][] {
    const key = `${i}.${week}`
    let w = this.weeks.get(key)
    if (w) {
      return w
    }
    const { o } = this
    const h = this.Habit(i)
    const r = new Rand(o.seed).fork(i + 1).fork(week + 0x7765656b)
    // a week a visit more or less than the habit, within --week
    const swing = r.next()
    const k = Math.min(o.week[1], Math.max(o.week[0], h.perWeek + (swing < 0.15 ? -1 : swing > 0.85 ? 1 : 0)))
    let days: number[] = []
    let adjacent = Infinity
    for (let tries = 0; tries < 40 && adjacent > 0; tries++) {
      const pick = Pick(r, k)
      // the Sunday before a Monday counts, so every weekday gets as many visits
      const adj = pick.filter((d) => pick.includes((d + 1) % 7)).length
      if (adj < adjacent) {
        days = pick
        adjacent = adj
      }
    }
    const mon = week * 7 - 3 // the local day of the week's Monday
    w = Array.from({ length: 7 }, () => [] as Visit[])
    for (const d of days) {
      const min = Math.round(Math.min(o.minutes[1], Math.max(o.minutes[0], h.min + 8 * r.normal())))
      let at = r.chance(0.7) ? h.minute + 30 * r.normal() : this.Arrival(r)
      at = Math.min(o.close * 60 - min, Math.max(o.open * 60, at))
      w[d].push({ member: i, t: Math.round(this.DayStart(mon + d) + at * MIN), min, easy: false })
    }
    if (this.weeks.size > 50000) {
      this.weeks.clear()
    }
    this.weeks.set(key, w)
    return w
  }

  // The expected members on the floor per member, by minute of the day, over a
  // sample of members and weeks.
  private Sample(): Float64Array {
    const on = new Float64Array(1440)
    for (let i = 0; i < SAMPLE_MEMBERS; i++) {
      for (let w = 0; w < SAMPLE_WEEKS; w++) {
        for (const day of this.SampleWeek(i, SAMPLE_WEEK0 + w)) {
          for (const v of day) {
            for (let m = Math.floor(v.minute); m < Math.min(1440, v.minute + v.min); m++) {
              on[m]++
            }
          }
        }
      }
      this.habits.clear()
      this.weeks.clear()
    }
    return on.map((x) => x / (SAMPLE_MEMBERS * SAMPLE_WEEKS * 7))
  }

  // The local minute of the day of time T.
  private MinuteOf(t: number): number {
    const local = t + this.Offset(t)
    return Math.floor((((local % DAY) + DAY) % DAY) / MIN)
  }

  // The ms the club's local time runs ahead of UTC at T.
  private Offset(t: number): number {
    const p = Object.fromEntries(this.fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]))
    const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second))
    return local - (t - (t % 1000))
  }

  // The time of the local midnight that starts local DAY; the offset of its
  // noon, so a change of daylight time at night moves no visit.
  private DayStart(day: number): number {
    return day * DAY - this.Offset(day * DAY + DAY / 2)
  }

  // The minute of the day and the length of each visit of member I in WEEK.
  private SampleWeek(i: number, week: number): { minute: number; min: number }[][] {
    const mon = this.DayStart(week * 7 - 3)
    return this.Week(i, week).map((day, d) => day.map((v) => ({ minute: (v.t - mon) / MIN - d * 1440, min: v.min })))
  }
}

// K of the days 0-6, at random, in order.
function Pick(r: Rand, k: number): number[] {
  const days = [0, 1, 2, 3, 4, 5, 6]
  for (let j = 0; j < k; j++) {
    const x = j + Math.floor(r.next() * (7 - j))
    ;[days[j], days[x]] = [days[x], days[j]]
  }
  return days.slice(0, k).sort((a, b) => a - b)
}

// Parse "<a>-<b>" into two numbers.
export function Range(s: string, what: string): [number, number] {
  const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(s)
  if (!m) {
    throw new Error(`${what} ${s}: want <a>-<b>`)
  }
  return [Number(m[1]), Number(m[2])]
}
