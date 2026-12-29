// The gym: members on the floor, each with an emulated Polar H10
// (src/strap/emu.ts) on a beat source, whose records go through the parser
// into the member feed (src/feed.ts) and an X2 client of the member's own, as
// each member's phone would write them.  Each member writes:
// - /home/<u>/heart/hr, sensor and session through the feed, in append mode;
// - /home/<u>/heart/limits once a run, at the first visit: the max heart rate
//   and the limits a doctor or a test set;
// - /home/<u>/heart/profile once a run, at the first visit: the age, weight, sex
//   and resting heart rate, which calories takes;
// - /club/<c>/floor, in lane mode: "in" at the start of the workout and "out"
//   at its end.
// The gym runs in one of three modes:
// - waves: n members start within the spread, play one workout each, and the
//   run ends when every workout has ended;
// - continuous: n slots on the floor take members from a larger pool; a member
//   whose workout ends leaves, and after a pause of 1-5 minutes the slot takes
//   another idle member of the pool, who plays a new workout.  The run ends at
//   --sec or a stop signal;
// - club: the pool trains by the week club.ts plans: each member comes a few
//   days a week within the opening hours, and the floor peaks at about n.  The
//   club's clock runs 1/scale times as fast as the real one, from --clock.  The
//   gym creates the streams of every member of the pool before the first
//   visit, so the userprocs list them all at their next start.  The run ends at
//   --sec or a stop signal.
// The gym takes the strap of a random member out of reach and drops the X2
// connection of a random member at the rates its options set, and runs at
// real-time pace.  A stop signal ends every workout on the floor, so the
// trainer screen keeps no member of a stopped gym; the club mode marks each
// member out and leaves the session open, and a restarted club goes on with
// the visits in progress under their sessions (Member.Join).
import { readFileSync } from 'node:fs'
import { Admin } from '../lib_x2cli/admin'
import { RawRecord, RawText, type Client } from '../lib_x2cli/client'
import { Reader } from '../lib_x2cli/reader'
import { ReopenedError, openWriter, type Writer } from '../lib_x2cli/writer'
import { FEED_STREAMS, MemberFeed, SessOf, type FeedStream } from '../src/feed.ts'
import { RandomWorkout, RecordingSource, WorkoutSource, type BeatSource, type Segment } from '../src/strap/beats.ts'
import { realClock } from '../src/strap/clock.ts'
import { EmuStrap } from '../src/strap/emu.ts'
import { ParseEvent } from '../src/strap/parse.ts'
import { Rand } from '../src/strap/rand.ts'
import { KeepConnected } from '../src/strap/strap.ts'
import { AppendLog, type LogState } from '../src/x2log.ts'
import { Club, EASY_LOAD, type Visit } from './club.ts'

// The link of one member's phone to X2: its client, which settles ready at
// its first login, and the call that drops the client's connection, false
// when none was up.
export type Link = { client: Client; ready: Promise<unknown>; drop: () => boolean }

// The state of the floor once a second: the seconds since the start, and the
// members training, getting ready (waiting) and flushing their streams after
// their workout (leaving), and the slots of a continuous run pausing between
// two visits.
// In the club mode, clock is the club's time (ms since the epoch).
export type FloorTick = { sec: number; on: number; waiting: number; leaving: number; pausing: number; clock?: number }

export type GymOpts = {
  n: number // members on the floor
  sec: number // the run's length; 0 runs until every workout ends, or with continuous until a stop signal
  spreadSec: number // members start at random within this many seconds
  club: string
  home: string // the members' home directories go under it: <home>/<u>
  seed: number
  continuous: boolean // keep n members on the floor, from a pool of members
  pool: number // with continuous: the members of the club; 0: 2 × n
  scale: number // multiplies the length of each generated workout and each pause between visits; in the club mode, the club's hours
  hours: [number, number] | null // the club mode: the hours the club opens and closes, local time of tz; n is the peak of the floor
  tz: string // the club's time zone
  week: [number, number] // the fewest and most visits of a member in a week
  minutes: [number, number] // the shortest and longest visit, in minutes of the club's clock
  clock: number // the club's time at the start of the run, ms since the epoch; 0: now
  firstDropSec: number // the first member to start drops its strap at this second of its workout and its X2 link 2 s later, where the drop rates are on; 0: never
  strapDropsPerHour: number // per member: the strap goes out of reach
  x2DropsPerHour: number // per member: the X2 connection drops
  rr: string[] // files of RR intervals in ms, one per line, played in turn; none: the generator
  over: string[] // members whose heart rate climbs past their limit within about a minute
  nocontact: [string, number][] // a member and the second of the run its skin contact goes
  stop: [string, number][] // a member and the second of the run its strap stops for good
  leave: [string, number][] // a member and the second of the run it ends its workout and leaves the floor
  join: [string, number][] // a member and the second of the run it starts its workout, past the spread
  empty: string[] // member streams the gym creates and writes nothing to, as the userprocs' runs create zones and alerts
  expect: boolean // keep the text of each record queued in MemberRun.expected, for a check
  link: (user: string) => Link // makes the X2 link of a member
  log: (line: string) => void
  signal?: AbortSignal // ends the run, and every workout on the floor
  observe?: (tick: FloorTick) => void // hears the floor once a second and at the end
}

export const GYM_DEFAULTS: Omit<GymOpts, 'link' | 'log'> = {
  n: 40,
  sec: 0,
  spreadSec: 120,
  club: 'sim',
  home: '/home',
  seed: 1,
  continuous: false,
  pool: 0,
  scale: 1,
  hours: null,
  tz: 'Europe/Berlin',
  week: [2, 5],
  minutes: [30, 80],
  clock: 0,
  firstDropSec: 0,
  strapDropsPerHour: 0,
  x2DropsPerHour: 0,
  rr: [],
  over: [],
  nocontact: [],
  stop: [],
  leave: [],
  join: [],
  empty: [],
  expect: false,
}

// The pause of a continuous slot between two visits, in seconds, before scale.
const PAUSE_SEC: [number, number] = [60, 300]
// The longest wait for the streams to take their last records after a stop
// signal.
const STOP_FLUSH_MS = 20000

// The limits record of a member (docs/design.md, section 5).
export type Limits = { t: number; by: string; hr_max: number; hr_cap: number | null; rules: string[]; text: string }

// The profile record of a member (docs/design.md, section 5).
export type Profile = { t: number; age: number; kg: number; sex: 'm' | 'f'; hr_rest: number }

// What the run did to one member, for a check:
// - expected: the text of each record the feed queued, by stream, with expect;
// - first: the eof of each stream when the run first opened it;
// - strapDrops: the times a drop took the strap's link down;
// - x2Drops: the X2 connections dropped; reopens: the reopens the logs heard;
// - visits: the workouts the member started; leaves: those that ended with the
//   member leaving the floor before the run ended;
// - workouts: the load profile of each visit, as JSON, with expect;
// - arrivals: in the club mode, the planned arrival of each visit played;
// - resumed: in the club mode, the visits in progress the run went on with
//   under the session a stopped gym left open;
// - open: in the club mode, the session the stop left open, else ''.
export type MemberRun = {
  user: string
  dir: string
  dev: string
  limits: Limits
  profile: Profile
  expected: Record<FeedStream, string[]>
  first: Record<FeedStream, bigint>
  strapDrops: number[]
  x2Drops: number
  reopens: number
  visits: number
  leaves: number
  workouts: string[]
  arrivals: number[]
  resumed: number
  open: string
  error: string
}

// The members' user names: gym01, gym02 ..., and in the club mode of a pool
// of POOL members m001, m002 ...
export function UserOf(i: number, pool = 0): string {
  return pool ? `m${String(i + 1).padStart(Math.max(3, String(pool).length), '0')}` : `gym${String(i + 1).padStart(2, '0')}`
}

// The strap of member I: SIM001 ..., and in the club mode CLUB0001 ...
function DevOf(i: number, club: boolean): string {
  return club ? `polar-h10:CLUB${String(i + 1).padStart(4, '0')}` : `polar-h10:SIM${String(i + 1).padStart(3, '0')}`
}

// Read a file of RR intervals: one number of ms per line; other lines skip.
export function ReadRr(path: string): number[] {
  return readFileSync(path, 'utf-8')
    .split('\n')
    .map((l) => Number(l.trim()))
    .filter((x) => Number.isFinite(x) && x > 200 && x < 2500)
}

// An abort signal that SIGTERM or SIGINT raises once, as systemd and podman
// stop the gym, or a person types C-c.
export function StopSignal(): AbortSignal {
  const ac = new AbortController()
  for (const s of ['SIGTERM', 'SIGINT'] as const) {
    process.once(s, () => ac.abort(s))
  }
  return ac.signal
}

// Scale the loads of PROFILE by F.
function Scaled(profile: Segment[], f: number): Segment[] {
  return profile.map((g) => ({ sec: g.sec, from: g.from * f, to: g.to * f }))
}

// PROFILE from its second SEC on: the rest of a workout that began SEC ago.
function Cut(profile: Segment[], sec: number): Segment[] {
  const ret: Segment[] = []
  let at = 0
  for (const g of profile) {
    if (at + g.sec > sec) {
      const k = Math.max(0, sec - at) / g.sec
      ret.push({ sec: at + g.sec - Math.max(at, sec), from: g.from + (g.to - g.from) * k, to: g.to })
    }
    at += g.sec
  }
  return ret
}

// Scale the lengths of PROFILE by F.
function Stretched(profile: Segment[], f: number): Segment[] {
  return f === 1 ? profile : profile.map((g) => ({ ...g, sec: g.sec * f }))
}

// A beat source that notes when it ended.
function Watched(src: BeatSource): { src: BeatSource; done: () => boolean } {
  let done = false
  return {
    done: () => done,
    src: {
      next() {
        const b = src.next()
        done = done || b === null
        return b
      },
    },
  }
}

// The floor marks read back at the start of a continuous run.
const FLOOR_BACK = 2000n

// Mark out each member of USERS whose last floor mark is "in": a gym that
// crashed or was killed left them on the trainer screen.  Return them.
async function ClearFloor(o: GymOpts, users: Set<string>): Promise<string[]> {
  const link = o.link('floor')
  try {
    await link.ready
    const path = `/club/${o.club}/floor`
    const admin = new Admin(link.client)
    try {
      for (const d of ['/club', `/club/${o.club}`]) {
        await admin.createDir(d)
      }
      await admin.createStream(path)
    } finally {
      admin.close()
    }
    const last = new Map<string, { event: string; dev: string }>()
    const reader = new Reader(link.client, path, (ev) => [ev.eof > FLOOR_BACK ? ev.eof - FLOOR_BACK : 0n, ev.eof])
    for (let m = await reader.next(); m; m = await reader.next()) {
      try {
        const rec = JSON.parse(RawText(m.payload) ?? '')
        last.set(rec.user, { event: rec.event, dev: rec.dev })
      } catch {
        // a mark of another writer that is no JSON
      }
    }
    const left = [...last].filter(([u, m]) => users.has(u) && m.event === 'in')
    if (left.length) {
      const floor = await openWriter(link.client, path, 'lane')
      await floor.publish(left.map(([user, m]) => RawRecord(JSON.stringify({ t: Date.now(), user, dev: m.dev, event: 'out' }))))
      // the answer to a sync follows the marks on the connection, so they landed
      await floor.sync()
      floor.close()
    }
    return left.map(([u]) => u)
  } finally {
    link.client.leave()
  }
}

// The last record of stream PATH as JSON, or null when it holds none or no
// JSON.
async function LastRecord(client: Client, path: string): Promise<Record<string, unknown> | null> {
  const reader = new Reader(client, path, (ev) => [ev.eof > 0n ? ev.eof - 1n : 0n, ev.eof])
  let last: Record<string, unknown> | null = null
  for (let m = await reader.next(); m; m = await reader.next()) {
    try {
      last = JSON.parse(RawText(m.payload) ?? '')
    } catch {
      last = null
    }
  }
  return last
}

// Settle after MS, or at once when STOP settles.
function Sleep(ms: number, stop: Promise<void>): Promise<void> {
  let id: ReturnType<typeof setTimeout> | undefined
  return Promise.race([new Promise<void>((done) => (id = setTimeout(done, ms))), stop]).finally(() => clearTimeout(id))
}

// Why a member's run ends its workout: the member leaves the floor; the wave
// run reached its end; the run stopped, which also ends a stopped strap's
// workout.
type EndWhy = 'leave' | 'deadline' | 'stop'

// A visit of the club mode as the member plays it: the seconds of real time
// its whole workout takes, and the seconds of it played before the start
// (startAt); its end; whether it is easy; its planned arrival on the club's
// clock; its session, which the arrival names, so a gym that restarts names
// it alike; and whether it began before the run planned it (midway).
type Planned = { full: number; skip: number; startAt: number; endAt: number; easy: boolean; arrival: number; sess: string; midway: boolean }

// The shortest rest of a visit in progress that a run starts afresh, in
// minutes of the club's clock; a visit whose session a stopped gym left open
// goes on with any rest.
const MIDWAY_MIN = 10

// How long before a planned arrival the member's client logs in and opens the
// streams.
const SETUP_LEAD_MS = 15000

// A member of the club: the traits the seed gives it, and the visit it makes
// now, from setup() to close().
class Member {
  readonly run: MemberRun
  state: 'idle' | 'waiting' | 'on' | 'stopped' | 'done' = 'idle'
  private o: GymOpts
  private i: number
  private r: Rand
  private restBpm: number
  private maxBpm: number
  private cap: number | null
  private battery: number
  private created = false
  // whether the member's home and streams exist
  made = false
  // settles when the run stops
  stopped: Promise<void> = new Promise(() => {})
  private link: Link | null = null
  private feed: MemberFeed | null = null
  private limitsLog: AppendLog | null = null
  private profileLog: AppendLog | null = null
  private floor: Writer | null = null
  private emu: EmuStrap | null = null
  private makeEmu: (() => EmuStrap) | null = null
  private ended: () => boolean = () => false
  private keep: (() => void) | null = null
  private timers: (() => void)[] = []
  // the floor marks of the visit still on their way
  private marks: Promise<void>[] = []
  private endWait: Promise<void> = Promise.resolve()
  private endDone: () => void = () => {}
  // the records queued and the reopens of the visits before this one
  private past = { queued: 0, reopens: 0 }
  // the beg of the session a resumed visit goes on with
  private resumeBeg = 0

  // FIRST: whether a member of the run took the first drops of firstDropSec
  private first: { taken: boolean }

  constructor(o: GymOpts, i: number, pool: number, first: { taken: boolean }) {
    this.o = o
    this.i = i
    this.first = first
    this.r = new Rand(o.seed).fork(i + 1)
    const user = UserOf(i, o.hours ? pool : 0)
    const r = this.r
    const age = Math.round(r.range(20, 65))
    this.restBpm = Math.round(r.range(50, 75))
    this.maxBpm = Math.round(208 - 0.7 * age + r.range(-6, 6))
    // every fourth member, and every member a check drives over, has a cap
    const capped = o.over.includes(user) || i % 4 === 3
    this.cap = capped ? Math.round(this.restBpm + (this.maxBpm - this.restBpm) * 0.75) : null
    this.battery = Math.round(r.range(20, 100))
    // a fork, so the draws of r after these stay those of a gym with no profile
    const body = r.fork(7)
    const sex = body.chance(0.5) ? 'm' : 'f'
    const kg = Math.round(sex === 'm' ? body.range(65, 100) : body.range(50, 85))
    this.run = {
      user,
      dir: `${o.home}/${user}/heart`,
      dev: DevOf(i, o.hours !== null),
      limits: {
        t: Date.now(),
        by: 'sim',
        hr_max: this.maxBpm,
        hr_cap: this.cap,
        rules: capped ? ['no_intervals'] : [],
        text: capped ? `cap ${this.cap}, no intervals` : '',
      },
      profile: { t: Date.now(), age, kg, sex, hr_rest: this.restBpm },
      expected: { hr: [], sensor: [], session: [] },
      first: { hr: -1n, sensor: -1n, session: -1n },
      strapDrops: [],
      x2Drops: 0,
      reopens: 0,
      visits: 0,
      leaves: 0,
      workouts: [],
      arrivals: [],
      resumed: 0,
      open: '',
      error: '',
    }
  }

  // Get ready for a visit whose workout and strap SEED picks, and in the club
  // mode PLAN sets the length and the load of: the member's client logs in,
  // creates the streams and opens them; the limits go out at the member's first
  // visit of the run.
  async setup(seed: number, plan: Planned | null = null): Promise<void> {
    const { o, run } = this
    this.state = 'waiting'
    const source = this.Source(seed, plan)
    const watched = Watched(source)
    this.ended = watched.done
    // the strap powers on at the start, so the workout's first beat comes then
    this.makeEmu = () => new EmuStrap({ clock: realClock, source: watched.src, dev: run.dev, seed, battery: this.battery })
    const link = o.link(run.user)
    this.link = link
    const feed = new MemberFeed(link.client, { dir: run.dir, dev: run.dev, club: o.club, onPush: o.expect ? (s, text) => run.expected[s].push(text) : undefined })
    this.feed = feed
    await link.ready
    if (!this.made) {
      const admin = new Admin(link.client)
      try {
        await this.create(admin)
      } finally {
        admin.close()
      }
    }
    await feed.open()
    if (!this.created) {
      for (const s of FEED_STREAMS) {
        run.first[s] = feed.logs[s].first
      }
      this.limitsLog = new AppendLog(link.client, `${run.dir}/limits`)
      await this.limitsLog.open()
      this.limitsLog.push(JSON.stringify(run.limits))
      this.profileLog = new AppendLog(link.client, `${run.dir}/profile`)
      await this.profileLog.open()
      this.profileLog.push(JSON.stringify(run.profile))
      this.created = true
    }
    this.floor = await openWriter(link.client, `/club/${o.club}/floor`, 'lane')
  }

  // Create the member's home and streams, and the floor, through ADMIN; a
  // create of a name that is there succeeds.
  async create(admin: Admin): Promise<void> {
    const { o, run } = this
    for (const d of [`${o.home}/${run.user}`, run.dir, '/club', `/club/${o.club}`]) {
      await admin.createDir(d)
    }
    await Promise.all([...FEED_STREAMS, 'limits', 'profile', ...o.empty].map((s) => admin.createStream(`${run.dir}/${s}`)))
    await admin.createStream(`/club/${o.club}/floor`)
    this.made = true
  }

  // Start the workout: the strap connects and the drops begin.  T0 is the
  // start of the run, which the times of the nocontact and stop options count
  // from.  The club mode's PLAN names the session, which RESUME goes on with.
  start(t0: number, plan: Planned | null = null, resume = false): void {
    const t = Date.now()
    const link = this.link!
    this.state = 'on'
    this.run.visits++
    this.endWait = new Promise((done) => (this.endDone = done))
    if (resume) {
      this.feed!.resume(plan!.sess, this.resumeBeg)
      this.run.resumed++
    } else {
      this.feed!.start(t, plan?.sess)
    }
    this.Floor('in')
    const emu = this.makeEmu!()
    this.emu = emu
    emu.on((ev) => {
      const rec = ParseEvent(ev)
      if (rec) {
        this.feed?.take(rec)
      }
    })
    this.keep = KeepConnected(emu, realClock)
    this.Every(this.o.strapDropsPerHour, () => {
      if (emu.up) {
        this.run.strapDrops.push(Date.now())
      }
      emu.drop(this.r.range(2, 20) * 1000)
    })
    this.Every(this.o.x2DropsPerHour, () => {
      if (link.drop()) {
        this.run.x2Drops++
      }
    })
    // the first member to start drops each kind once, so a short run sees both
    if (this.o.firstDropSec > 0 && !this.first.taken) {
      this.first.taken = true
      const sec = this.o.firstDropSec
      if (this.o.strapDropsPerHour > 0) {
        this.timers.push(
          realClock.after(sec * 1000, () => {
            if (emu.up) {
              this.run.strapDrops.push(Date.now())
            }
            emu.drop(5000)
          }),
        )
      }
      if (this.o.x2DropsPerHour > 0) {
        this.timers.push(
          realClock.after((sec + 2) * 1000, () => {
            if (link.drop()) {
              this.run.x2Drops++
            }
          }),
        )
      }
    }
    for (const [user, sec] of this.o.nocontact) {
      if (user === this.run.user) {
        this.timers.push(realClock.after(t0 + sec * 1000 - Date.now(), () => emu.setContact(false)))
      }
    }
    for (const [user, sec] of this.o.stop) {
      if (user === this.run.user) {
        this.timers.push(
          realClock.after(t0 + sec * 1000 - Date.now(), () => {
            this.state = 'stopped'
            this.Halt()
          }),
        )
      }
    }
    for (const [user, sec] of this.o.leave) {
      if (user === this.run.user) {
        this.timers.push(realClock.after(t0 + sec * 1000 - Date.now(), () => this.end('leave')))
      }
    }
  }

  // End the workout when its beats ran out; true once the member is off the
  // floor or stopped.
  poll(): boolean {
    if (this.state === 'on' && this.ended() && !this.emu?.up) {
      this.end('leave')
    }
    return this.state === 'done' || this.state === 'stopped'
  }

  // End the workout now: the strap stops, the session and the floor mark end.
  // A stopped strap's workout ends only at a stop of the run.  In the club
  // mode a stop leaves the session open, so the visit goes on under it when
  // the gym starts again; the "out" mark takes the member off the trainer
  // screen meanwhile.
  end(why: EndWhy): void {
    const was = this.state
    if (was === 'on' || was === 'waiting' || (was === 'stopped' && why === 'stop')) {
      this.state = 'done'
      this.Halt()
      if (was !== 'waiting') {
        if (why === 'stop' && this.o.hours) {
          this.run.open = this.feed!.session
        } else {
          this.feed!.end(Date.now())
        }
        this.Floor('out')
        if (why === 'leave') {
          this.run.leaves++
        }
      }
      this.endDone()
    }
  }

  // Make one visit of a continuous run: get ready, train until the workout
  // ends, leave, and wait until every stream holds every record.  STOPPING
  // says that the run stopped, so the member leaves at once.
  async visit(seed: number, t0: number, stopping: () => boolean, plan: Planned | null = null): Promise<void> {
    try {
      await this.setup(seed, plan)
      const how = plan && !stopping() ? await this.Join(plan) : 'start'
      if (plan && !stopping()) {
        await Sleep(Math.max(0, plan.startAt - Date.now()), this.stopped)
      }
      if (stopping() || how === 'skip') {
        this.end('stop')
      } else {
        this.start(t0, plan, how === 'resume')
        if (plan) {
          // a member whose client got ready late still leaves on time
          this.timers.push(realClock.after(plan.endAt - Date.now(), () => this.end('leave')))
        }
        await this.endWait
      }
      await this.flush()
    } catch (e) {
      this.Fail(e)
    }
    this.close()
  }

  // How the member joins the visit PLAN of the club mode: a visit that began
  // before the run goes on under its session when a stopped gym left that
  // open, gets skipped when a session of it ended or when less than
  // MIDWAY_MIN of it is left, and starts afresh otherwise.
  private async Join(plan: Planned): Promise<'start' | 'resume' | 'skip'> {
    if (!plan.midway) {
      return 'start'
    }
    const last = await LastRecord(this.link!.client, `${this.run.dir}/session`)
    if (last?.sess === plan.sess) {
      if (last.end === null && typeof last.beg === 'number') {
        this.resumeBeg = last.beg
        return 'resume'
      }
      return 'skip'
    }
    // a session that began within the visit under another name, as a gym of
    // an earlier version names it, and ended, ended the visit
    if (last && last.end !== null && typeof last.beg === 'number' && last.beg >= plan.startAt - plan.skip * 1000 - 60000) {
      return 'skip'
    }
    return plan.endAt - plan.startAt < (MIDWAY_MIN * 60000 * this.o.scale) ? 'skip' : 'start'
  }

  // Wait until every stream holds every record queued; record the reopens.
  async flush(): Promise<void> {
    if (!this.feed) {
      return
    }
    try {
      await Promise.all([...this.Logs().map(([, l]) => l.flush()), ...this.marks.splice(0)])
    } catch (e) {
      this.Fail(e)
    }
  }

  // Close the visit's streams and client; the member turns idle.
  close(): void {
    this.Halt()
    for (const [, l] of this.Logs()) {
      l.close()
    }
    if (this.feed) {
      const st = Object.values(this.feed.logs).map((l) => l.state)
      this.past.queued += st.reduce((n, s) => n + s.pushed, 0)
      this.past.reopens += st.reduce((n, s) => n + s.reopens, 0)
      this.run.reopens = this.past.reopens
    }
    this.floor?.close()
    this.link?.client.leave()
    this.feed = null
    this.marks = []
    this.limitsLog = null
    this.profileLog = null
    this.floor = null
    this.link = null
    this.emu = null
    this.state = 'idle'
  }

  // The state of each log of the visit, by stream name.
  logStates(): [string, LogState][] {
    return this.Logs().map(([n, l]) => [n, l.state])
  }

  // Records queued and records waiting in the outboxes, over every visit.
  counts(): { queued: number; waiting: number; reopens: number } {
    const st = this.feed ? Object.values(this.feed.logs).map((l) => l.state) : []
    return {
      queued: this.past.queued + st.reduce((n, s) => n + s.pushed, 0),
      waiting: st.reduce((n, s) => n + s.waiting, 0),
      reopens: this.past.reopens + st.reduce((n, s) => n + s.reopens, 0),
    }
  }

  // The beats of a visit whose workout SEED picks: a recording, or a
  // generated workout of the member's traits, which PLAN stretches to its
  // length and lightens when easy.
  private Source(seed: number, plan: Planned | null): BeatSource {
    const { o, run } = this
    const base = RandomWorkout(seed)
    let profile = Stretched(base, o.scale)
    if (plan) {
      profile = Cut(Stretched(base, plan.full / base.reduce((n, g) => n + g.sec, 0)), plan.skip)
      if (plan.easy) {
        profile = Scaled(profile, EASY_LOAD)
      }
      run.arrivals.push(plan.arrival)
    }
    if (o.over.includes(run.user)) {
      // the load ramps to max in 20 s, and the heart rate follows it with its lag
      profile = [{ sec: 20, from: 0.3, to: 1 }, { sec: 3600, from: 1, to: 1 }]
    } else if (this.cap !== null) {
      // a capped member's workout keeps the heart rate 5 below the cap
      const top = Math.max(...profile.map((g) => Math.max(g.from, g.to)))
      profile = Scaled(profile, Math.min(1, (this.cap - 5 - this.restBpm) / ((this.maxBpm - this.restBpm) * top)))
    }
    if (o.expect) {
      run.workouts.push(JSON.stringify(profile))
    }
    return o.rr.length
      ? RecordingSource(ReadRr(o.rr[this.i % o.rr.length]))
      : new WorkoutSource({ seed, restBpm: this.restBpm, maxBpm: this.maxBpm, profile })
  }

  private Logs(): [string, AppendLog][] {
    const ret: [string, AppendLog][] = this.feed ? Object.entries(this.feed.logs) : []
    if (this.limitsLog) {
      ret.push(['limits', this.limitsLog])
    }
    if (this.profileLog) {
      ret.push(['profile', this.profileLog])
    }
    return ret
  }

  private Fail(e: unknown): void {
    this.run.error = e instanceof Error ? e.message : String(e)
    this.o.log(`sim.error  user:${this.run.user}  ${this.run.error}`)
  }

  private Halt(): void {
    for (const t of this.timers.splice(0)) {
      t()
    }
    if (this.keep) {
      this.keep()
      this.keep = null
    }
    this.emu?.powerOff()
  }

  // Call FN at the random times of a Poisson process of PERHOUR an hour.
  private Every(perHour: number, fn: () => void): void {
    const next = () => {
      const wait = this.r.wait(perHour / 3600000)
      if (wait !== Infinity) {
        this.timers.push(
          realClock.after(wait, () => {
            fn()
            next()
          }),
        )
      }
    }
    next()
  }

  // Mark the member in or out on the floor.  A lane writer has no way to
  // confirm a record across a reopen, so a reopen sends the mark once more.
  private Floor(event: 'in' | 'out'): void {
    const rec = { t: Date.now(), user: this.run.user, dev: this.run.dev, event }
    const floor = this.floor
    const send = async (again: boolean): Promise<void> => {
      try {
        await floor?.publish([RawRecord(JSON.stringify(rec))])
      } catch (e) {
        if (e instanceof ReopenedError && again) {
          await send(false)
        }
      }
    }
    this.marks.push(send(true))
  }
}

// Run the gym, and return what it did to each member of the club.
export async function RunGym(o: GymOpts): Promise<MemberRun[]> {
  const club = o.hours ? ClubOf(o) : null
  const size = PoolSize(o)
  const first = { taken: false }
  const members = Array.from({ length: size }, (_, i) => new Member(o, i, size, first))
  let stopDone: () => void = () => {}
  const stop = new Promise<void>((done) => (stopDone = done))
  for (const m of members) {
    m.stopped = stop
  }
  let stopping = false
  let pausing = 0
  let t0 = Date.now()
  // the club's clock at real time NOW, which starts once every member's streams exist
  let c0 = o.clock || t0
  const clock = (now: number) => c0 + (now - t0) / o.scale
  const status = (now: number) => {
    const c = members.map((m) => m.counts())
    const on = members.filter((m) => m.state === 'on').length
    const visits = members.reduce((n, m) => n + m.run.visits, 0)
    o.log(
      `sim.status  sec:${Math.round((now - t0) / 1000)}  on:${on}  queued:${Sum(c, 'queued')}  waiting:${Sum(c, 'waiting')}  ` +
        `strap_drops:${members.reduce((n, m) => n + m.run.strapDrops.length, 0)}  x2_drops:${members.reduce((n, m) => n + m.run.x2Drops, 0)}  reopens:${Sum(c, 'reopens')}` +
        (o.continuous || club ? `  visits:${visits}  pausing:${pausing}` : '') +
        (club ? `  clock:${Local(clock(now), o.tz)}  target:${club.target(size, clock(now)).toFixed(1)}` : ''),
    )
  }
  const count = (state: Member['state']) => members.filter((m) => m.state === state).length
  const tick = (now: number) =>
    o.observe?.({ sec: (now - t0) / 1000, on: count('on'), waiting: count('waiting'), leaving: count('done'), pausing, clock: club ? clock(now) : undefined })

  let slots: Promise<void>[] = []
  let starts: (() => void)[] = []
  // the club mode's next step: get the members ready whose visits arrive within the setup lead
  let plan: (now: number) => void = () => {}
  if (club) {
    o.log(
      `sim.setup  members:${o.n}  pool:${size}  club:${o.club}  home:${o.home}  mode:club  hours:${o.hours!.join('-')}  tz:${o.tz}  ` +
        `week:${o.week.join('-')}  minutes:${o.minutes.join('-')}  scale:${o.scale}  clock:${Local(c0, o.tz)}`,
    )
    const hourly = club.hourly(size)
    o.log(`sim.setup  target by hour: ${hourly.map((x, h) => `${h}:${x.toFixed(0)}`).join(' ')}  member-hours a day:${hourly.reduce((a, b) => a + b, 0).toFixed(0)}`)
    const cleared = await ClearFloor(o, new Set(members.map((m) => m.run.user)))
    if (cleared.length) {
      o.log(`sim.setup  marked out the members a stopped gym left on the floor: ${cleared.join(',')}`)
    }
    await CreateAll(o, members)
    t0 = Date.now()
    c0 = o.clock || t0
    o.log(`sim.club  ready  members:${size}  clock:${Local(c0, o.tz)}`)
    const queue: Visit[] = []
    // the timers of the visits to come, and the visits on their way
    const timers = new Set<() => void>()
    const visiting = new Set<Promise<void>>()
    starts = [() => timers.forEach((c) => c())]
    slots = [new Promise<void>((done) => stop.then(() => setTimeout(() => Promise.all([...visiting]).then(() => done()), 0)))]
    let next = 0
    let day = club.dayOf(clock(Date.now())) - 1
    plan = (now: number) => {
      const cnow = clock(now)
      const horizon = clock(now + SETUP_LEAD_MS + 2000)
      for (; day <= club.dayOf(horizon); day++) {
        queue.push(...club.day(day, size))
      }
      for (; next < queue.length && queue[next].t <= horizon; next++) {
        const v = queue[next]
        const end = v.t + v.min * 60000
        // a visit the run starts in its middle plays what is left of it (Member.Join)
        if (end - Math.max(v.t, cnow) < 60000) {
          continue
        }
        const midway = v.t < cnow
        // the member gets ready SETUP_LEAD_MS before the arrival, so the workout starts on time
        const cancel = realClock.after(Math.max(0, (v.t - cnow) * o.scale - SETUP_LEAD_MS), () => {
          timers.delete(cancel)
          const m = members[v.member]
          if (stopping || m.state !== 'idle') {
            return
          }
          const real = (c: number) => t0 + (c - c0) * o.scale
          const startAt = Math.max(Date.now(), real(v.t))
          const full = (real(end) - real(v.t)) / 1000
          const skip = Math.max(0, startAt - real(v.t)) / 1000
          const seed = (Math.imul(o.seed, 0x9e3779b1) ^ Math.imul(v.member + 1, 0x85ebca6b) ^ Math.floor(v.t / 60000)) >>> 0
          const sess = SessOf(v.t, m.run.dev)
          const p: Promise<void> = m.visit(seed, t0, () => stopping, { full, skip, startAt, endAt: real(end), easy: v.easy, arrival: v.t, sess, midway }).finally(() => visiting.delete(p))
          visiting.add(p)
        })
        timers.add(cancel)
      }
      queue.splice(0, next)
      next = 0
    }
    plan(Date.now())
  } else if (o.continuous) {
    // the visits draw from the start time too, so a restarted gym plays new workouts
    const vr = new Rand(o.seed).fork(t0 % 0x7fffffff)
    o.log(`sim.setup  members:${o.n}  pool:${size}  club:${o.club}  home:${o.home}  mode:continuous  scale:${o.scale}`)
    const cleared = await ClearFloor(o, new Set(members.map((m) => m.run.user)))
    if (cleared.length) {
      o.log(`sim.setup  marked out the members a stopped gym left on the floor: ${cleared.join(',')}`)
    }
    const slot = async () => {
      await Sleep(vr.range(0, o.spreadSec * 1000), stop)
      while (!stopping) {
        const idle = members.filter((m) => m.state === 'idle')
        const m = idle[Math.floor(vr.next() * idle.length)]
        await m.visit(Math.floor(vr.next() * 0x7fffffff), t0, () => stopping)
        if (stopping) {
          break
        }
        pausing++
        await Sleep(vr.range(PAUSE_SEC[0], PAUSE_SEC[1]) * 1000 * o.scale, stop)
        pausing--
      }
    }
    slots = Array.from({ length: o.n }, slot)
  } else {
    o.log(`sim.setup  members:${o.n}  club:${o.club}  home:${o.home}`)
    await Promise.all(members.map((m, i) => m.setup(o.seed * 1000 + i)))
    const r = new Rand(o.seed)
    const joins = new Map(o.join)
    starts = members.map((m) => {
      const at = r.range(0, o.spreadSec * 1000)
      const join = joins.get(m.run.user)
      return realClock.after(join === undefined ? at : t0 + join * 1000 - Date.now(), () => m.start(t0))
    })
  }

  let last = 0
  let why: EndWhy = 'deadline'
  for (;;) {
    await Sleep(1000, new Promise(() => {}))
    const now = Date.now()
    plan(now)
    const deadline = o.sec > 0 && now - t0 >= o.sec * 1000
    const all = members.map((m) => m.poll()).every(Boolean) && !o.continuous && !club
    const signaled = o.signal?.aborted ?? false
    tick(now)
    if (now - last >= 10000 || deadline || all || signaled) {
      last = now
      status(now)
    }
    if (signaled) {
      o.log(`sim.stop  signal:${o.signal!.reason}  ending every workout on the floor`)
      why = 'stop'
      break
    }
    if (deadline || all) {
      why = o.continuous || club ? 'stop' : 'deadline'
      break
    }
  }
  stopping = true
  tick(Date.now())
  for (const s of starts) {
    s()
  }
  for (const m of members) {
    m.end(why)
  }
  stopDone()
  o.log('sim.flush  waiting until every stream holds every record')
  const report = setInterval(() => {
    for (const m of members) {
      for (const [name, st] of m.logStates()) {
        if (st.waiting) {
          o.log(`sim.flush  stream:${m.run.dir}/${name}  base:${st.base}  waiting:${st.waiting}  sent:${st.sent}  syncing:${st.syncing ? 'Y' : 'N'}`)
        }
      }
    }
  }, 10000)
  const flushed = o.continuous || club ? Promise.all(slots) : Promise.all(members.map((m) => m.flush()))
  if (why === 'stop' && o.signal?.aborted) {
    let late = true
    await Promise.race([flushed.then(() => (late = false)), new Promise((done) => setTimeout(done, STOP_FLUSH_MS))])
    if (late) {
      o.log(`sim.flush  gave up after ${STOP_FLUSH_MS / 1000} s`)
    }
  } else {
    await flushed
  }
  clearInterval(report)
  for (const m of members) {
    m.close()
  }
  return members.map((m) => m.run)
}

// The members of the pool of a run of O.
export function PoolSize(o: Omit<GymOpts, 'link' | 'log'>): number {
  return o.hours ? Math.max(o.n, o.pool || ClubOf(o).poolFor(o.n)) : o.continuous ? Math.max(o.n, o.pool || 2 * o.n) : o.n
}

// The planner of the club mode's week.
export function ClubOf(o: Omit<GymOpts, 'link' | 'log'>): Club {
  return new Club({ open: o.hours![0], close: o.hours![1], tz: o.tz, week: o.week, minutes: o.minutes, seed: o.seed })
}

// The local time T in time zone TZ, as 2027-01-04T06:00.
function Local(t: number, tz: string): string {
  return new Date(t).toLocaleString('sv-SE', { timeZone: tz, hour12: false }).replace(' ', 'T').slice(0, 16)
}

// The members of the pool at once.
const CREATE_BATCH = 20

// Create the home and streams of every member, a batch at a time, over one
// link, so the userprocs list each member at their next start.
async function CreateAll(o: GymOpts, members: Member[]): Promise<void> {
  const link = o.link('create')
  try {
    await link.ready
    const admin = new Admin(link.client)
    try {
      for (let i = 0; i < members.length; i += CREATE_BATCH) {
        await Promise.all(members.slice(i, i + CREATE_BATCH).map((m) => m.create(admin)))
      }
    } finally {
      admin.close()
    }
  } finally {
    link.client.leave()
  }
}

function Sum<K extends string>(xs: Record<K, number>[], k: K): number {
  return xs.reduce((n, x) => n + x[k], 0)
}
