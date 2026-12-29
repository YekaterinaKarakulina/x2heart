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
// The gym runs in one of two modes:
// - waves: n members start within the spread, play one workout each, and the
//   run ends when every workout has ended;
// - continuous: n slots on the floor take members from a larger pool; a member
//   whose workout ends leaves, and after a pause of 1-5 minutes the slot takes
//   another idle member of the pool, who plays a new workout.  The run ends at
//   --sec or a stop signal.
// The gym takes the strap of a random member out of reach and drops the X2
// connection of a random member at the rates its options set, and runs at
// real-time pace.  A stop signal ends every workout on the floor, so the
// trainer screen keeps no member of a stopped gym.
import { readFileSync } from 'node:fs'
import { Admin } from '../lib_x2cli/admin'
import { RawRecord, RawText, type Client } from '../lib_x2cli/client'
import { Reader } from '../lib_x2cli/reader'
import { ReopenedError, openWriter, type Writer } from '../lib_x2cli/writer'
import { FEED_STREAMS, MemberFeed, type FeedStream } from '../src/feed.ts'
import { RandomWorkout, RecordingSource, WorkoutSource, type BeatSource, type Segment } from '../src/strap/beats.ts'
import { realClock } from '../src/strap/clock.ts'
import { EmuStrap } from '../src/strap/emu.ts'
import { ParseEvent } from '../src/strap/parse.ts'
import { Rand } from '../src/strap/rand.ts'
import { KeepConnected } from '../src/strap/strap.ts'
import { AppendLog, type LogState } from '../src/x2log.ts'

// The link of one member's phone to X2: its client, which settles ready at
// its first login, and the call that drops the client's connection, false
// when none was up.
export type Link = { client: Client; ready: Promise<unknown>; drop: () => boolean }

// The state of the floor once a second: the seconds since the start, and the
// members training, getting ready (waiting) and flushing their streams after
// their workout (leaving), and the slots of a continuous run pausing between
// two visits.
export type FloorTick = { sec: number; on: number; waiting: number; leaving: number; pausing: number }

export type GymOpts = {
  n: number // members on the floor
  sec: number // the run's length; 0 runs until every workout ends, or with continuous until a stop signal
  spreadSec: number // members start at random within this many seconds
  club: string
  home: string // the members' home directories go under it: <home>/<u>
  seed: number
  continuous: boolean // keep n members on the floor, from a pool of members
  pool: number // with continuous: the members of the club; 0: 2 × n
  scale: number // multiplies the length of each generated workout and each pause between visits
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
// - workouts: the load profile of each visit, as JSON, with expect.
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
  error: string
}

// The members' user names: gym01, gym02 ...
export function UserOf(i: number): string {
  return `gym${String(i + 1).padStart(2, '0')}`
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

// Settle after MS, or at once when STOP settles.
function Sleep(ms: number, stop: Promise<void>): Promise<void> {
  let id: ReturnType<typeof setTimeout> | undefined
  return Promise.race([new Promise<void>((done) => (id = setTimeout(done, ms))), stop]).finally(() => clearTimeout(id))
}

// Why a member's run ends its workout: the member leaves the floor; the wave
// run reached its end; the run stopped, which also ends a stopped strap's
// workout.
type EndWhy = 'leave' | 'deadline' | 'stop'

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

  constructor(o: GymOpts, i: number) {
    this.o = o
    this.i = i
    this.r = new Rand(o.seed).fork(i + 1)
    const user = UserOf(i)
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
      dev: `polar-h10:SIM${String(i + 1).padStart(3, '0')}`,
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
      error: '',
    }
  }

  // Get ready for a visit whose workout and strap SEED picks: the member's
  // client logs in, creates the streams and opens them; the limits go out at
  // the member's first visit of the run.
  async setup(seed: number): Promise<void> {
    const { o, run } = this
    this.state = 'waiting'
    const source = this.Source(seed)
    const watched = Watched(source)
    this.ended = watched.done
    // the strap powers on at the start, so the workout's first beat comes then
    this.makeEmu = () => new EmuStrap({ clock: realClock, source: watched.src, dev: run.dev, seed, battery: this.battery })
    const link = o.link(run.user)
    this.link = link
    const feed = new MemberFeed(link.client, { dir: run.dir, dev: run.dev, club: o.club, onPush: o.expect ? (s, text) => run.expected[s].push(text) : undefined })
    this.feed = feed
    await link.ready
    if (!this.created) {
      const admin = new Admin(link.client)
      try {
        for (const d of [`${o.home}/${run.user}`, run.dir, '/club', `/club/${o.club}`]) {
          await admin.createDir(d)
        }
        for (const s of [...FEED_STREAMS, 'limits', 'profile', ...o.empty]) {
          await admin.createStream(`${run.dir}/${s}`)
        }
        await admin.createStream(`/club/${o.club}/floor`)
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

  // Start the workout: the strap connects and the drops begin.  T0 is the
  // start of the run, which the times of the nocontact and stop options count
  // from.
  start(t0: number): void {
    const t = Date.now()
    const link = this.link!
    this.state = 'on'
    this.run.visits++
    this.endWait = new Promise((done) => (this.endDone = done))
    this.feed!.start(t)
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
  // A stopped strap's workout ends only at a stop of the run.
  end(why: EndWhy): void {
    const was = this.state
    if (was === 'on' || was === 'waiting' || (was === 'stopped' && why === 'stop')) {
      this.state = 'done'
      this.Halt()
      if (was !== 'waiting') {
        this.feed!.end(Date.now())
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
  async visit(seed: number, t0: number, stopping: () => boolean): Promise<void> {
    try {
      await this.setup(seed)
      if (stopping()) {
        this.end('stop')
      } else {
        this.start(t0)
        await this.endWait
      }
      await this.flush()
    } catch (e) {
      this.Fail(e)
    }
    this.close()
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
  // generated workout of the member's traits.
  private Source(seed: number): BeatSource {
    const { o, run } = this
    let profile = Stretched(RandomWorkout(seed), o.scale)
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
  const size = o.continuous ? Math.max(o.n, o.pool || 2 * o.n) : o.n
  const members = Array.from({ length: size }, (_, i) => new Member(o, i))
  let stopDone: () => void = () => {}
  const stop = new Promise<void>((done) => (stopDone = done))
  let stopping = false
  let pausing = 0
  const t0 = Date.now()
  const status = (now: number) => {
    const c = members.map((m) => m.counts())
    const on = members.filter((m) => m.state === 'on').length
    const visits = members.reduce((n, m) => n + m.run.visits, 0)
    o.log(
      `sim.status  sec:${Math.round((now - t0) / 1000)}  on:${on}  queued:${Sum(c, 'queued')}  waiting:${Sum(c, 'waiting')}  ` +
        `strap_drops:${members.reduce((n, m) => n + m.run.strapDrops.length, 0)}  x2_drops:${members.reduce((n, m) => n + m.run.x2Drops, 0)}  reopens:${Sum(c, 'reopens')}` +
        (o.continuous ? `  visits:${visits}  pausing:${pausing}` : ''),
    )
  }
  const count = (state: Member['state']) => members.filter((m) => m.state === state).length
  const tick = (now: number) => o.observe?.({ sec: (now - t0) / 1000, on: count('on'), waiting: count('waiting'), leaving: count('done'), pausing })

  let slots: Promise<void>[] = []
  let starts: (() => void)[] = []
  if (o.continuous) {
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
    const deadline = o.sec > 0 && now - t0 >= o.sec * 1000
    const all = members.map((m) => m.poll()).every(Boolean) && !o.continuous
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
      why = o.continuous ? 'stop' : 'deadline'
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
  const flushed = o.continuous ? Promise.all(slots) : Promise.all(members.map((m) => m.flush()))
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

function Sum<K extends string>(xs: Record<K, number>[], k: K): number {
  return xs.reduce((n, x) => n + x[k], 0)
}
