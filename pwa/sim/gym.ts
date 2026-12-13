// The gym: N members on the floor, each with an emulated Polar H10
// (src/strap/emu.ts) on a beat source, whose records go through the parser
// into the member feed (src/feed.ts) and an X2 client of the member's own, as
// each member's phone would write them.  Each member writes:
// - /home/<u>/heart/hr, sensor and session through the feed, in append mode;
// - /home/<u>/heart/limits once at the start: the max heart rate and the
//   limits a doctor or a test set;
// - /club/<c>/floor, in lane mode: "in" at the start of the workout and "out"
//   at its end.
// The gym takes the strap of a random member out of reach and drops the X2
// connection of a random member at the rates its options set, and runs at
// real-time pace.
import { readFileSync } from 'node:fs'
import { Admin } from '../lib_x2cli/admin'
import { RawRecord, type Client } from '../lib_x2cli/client'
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

export type GymOpts = {
  n: number // members
  sec: number // the run's length; 0 runs until every workout ends
  spreadSec: number // members start at random within this many seconds
  club: string
  home: string // the members' home directories go under it: <home>/<u>
  seed: number
  strapDropsPerHour: number // per member: the strap goes out of reach
  x2DropsPerHour: number // per member: the X2 connection drops
  rr: string[] // files of RR intervals in ms, one per line, played in turn; none: the generator
  over: string[] // members whose heart rate climbs past their limit within about a minute
  nocontact: [string, number][] // a member and the second of the run its skin contact goes
  stop: [string, number][] // a member and the second of the run its strap stops for good
  leave: [string, number][] // a member and the second of the run it ends its workout and leaves the floor
  link: (user: string) => Link // makes the X2 link of a member
  log: (line: string) => void
}

export const GYM_DEFAULTS: Omit<GymOpts, 'link' | 'log'> = {
  n: 40,
  sec: 0,
  spreadSec: 120,
  club: 'sim',
  home: '/home',
  seed: 1,
  strapDropsPerHour: 0,
  x2DropsPerHour: 0,
  rr: [],
  over: [],
  nocontact: [],
  stop: [],
  leave: [],
}

// The limits record of a member (docs/design.md, section 5).
export type Limits = { t: number; by: string; hr_max: number; hr_cap: number | null; rules: string[]; text: string }

// What the run did to one member, for a check:
// - expected: the text of each record the feed queued, by stream;
// - first: the eof of each stream when the run opened it;
// - strapDrops: the times a drop took the strap's link down;
// - x2Drops: the X2 connections dropped; reopens: the reopens the logs heard.
export type MemberRun = {
  user: string
  dir: string
  dev: string
  limits: Limits
  expected: Record<FeedStream, string[]>
  first: Record<FeedStream, bigint>
  strapDrops: number[]
  x2Drops: number
  reopens: number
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

// Scale the loads of PROFILE by F.
function Scaled(profile: Segment[], f: number): Segment[] {
  return profile.map((g) => ({ sec: g.sec, from: g.from * f, to: g.to * f }))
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

class Member {
  readonly run: MemberRun
  private o: GymOpts
  private r: Rand
  private link: Link
  private feed: MemberFeed
  private emu: EmuStrap | null = null
  private makeEmu: () => EmuStrap
  private ended: () => boolean
  private keep: (() => void) | null = null
  private floor: Writer | null = null
  private limitsLog: AppendLog
  private timers: (() => void)[] = []
  state: 'waiting' | 'on' | 'stopped' | 'done' = 'waiting'

  constructor(o: GymOpts, i: number) {
    this.o = o
    this.r = new Rand(o.seed).fork(i + 1)
    const user = UserOf(i)
    const dir = `${o.home}/${user}/heart`
    const dev = `polar-h10:SIM${String(i + 1).padStart(3, '0')}`
    const r = this.r
    const age = Math.round(r.range(20, 65))
    const restBpm = Math.round(r.range(50, 75))
    const maxBpm = Math.round(208 - 0.7 * age + r.range(-6, 6))
    const over = o.over.includes(user)
    // every fourth member, and every member a check drives over, has a cap
    const capped = over || i % 4 === 3
    const cap = capped ? Math.round(restBpm + (maxBpm - restBpm) * 0.75) : null
    let profile = RandomWorkout(o.seed * 1000 + i)
    if (over) {
      // the load ramps to max in 20 s, and the heart rate follows it with its lag
      profile = [{ sec: 20, from: 0.3, to: 1 }, { sec: 3600, from: 1, to: 1 }]
    } else if (cap !== null) {
      // a capped member's workout keeps the heart rate 5 below the cap
      const top = Math.max(...profile.map((g) => Math.max(g.from, g.to)))
      profile = Scaled(profile, Math.min(1, (cap - 5 - restBpm) / ((maxBpm - restBpm) * top)))
    }
    const source: BeatSource = o.rr.length
      ? RecordingSource(ReadRr(o.rr[i % o.rr.length]))
      : new WorkoutSource({ seed: o.seed * 1000 + i, restBpm, maxBpm, profile })
    const watched = Watched(source)
    this.ended = watched.done
    const battery = Math.round(r.range(20, 100))
    // the strap powers on at the start, so the workout's first beat comes then
    this.makeEmu = () => new EmuStrap({ clock: realClock, source: watched.src, dev, seed: o.seed * 1000 + i, battery })
    this.link = o.link(user)
    const limits: Limits = {
      t: Date.now(),
      by: 'sim',
      hr_max: maxBpm,
      hr_cap: cap,
      rules: capped ? ['no_intervals'] : [],
      text: capped ? `не выше ${cap}, без интервалов` : '',
    }
    this.run = {
      user,
      dir,
      dev,
      limits,
      expected: { hr: [], sensor: [], session: [] },
      first: { hr: -1n, sensor: -1n, session: -1n },
      strapDrops: [],
      x2Drops: 0,
      reopens: 0,
      error: '',
    }
    this.feed = new MemberFeed(this.link.client, { dir, dev, club: o.club, onPush: (s, text) => this.run.expected[s].push(text) })
    this.limitsLog = new AppendLog(this.link.client, `${dir}/limits`)
  }

  // Create the member's streams and open them.
  async setup(): Promise<void> {
    await this.link.ready
    const admin = new Admin(this.link.client)
    const { home, club } = this.o
    const dir = this.run.dir
    try {
      for (const d of [`${home}/${this.run.user}`, dir, '/club', `/club/${club}`]) {
        await admin.createDir(d)
      }
      for (const s of [...FEED_STREAMS, 'limits']) {
        await admin.createStream(`${dir}/${s}`)
      }
      await admin.createStream(`/club/${club}/floor`)
    } finally {
      admin.close()
    }
    await this.feed.open()
    for (const s of FEED_STREAMS) {
      this.run.first[s] = this.feed.logs[s].first
    }
    await this.limitsLog.open()
    this.limitsLog.push(JSON.stringify(this.run.limits))
    this.floor = await openWriter(this.link.client, `/club/${club}/floor`, 'lane')
  }

  // Start the workout: the strap connects and the drops begin.  T0 is the
  // start of the run, which the times of the nocontact and stop options count
  // from.
  start(t0: number): void {
    const t = Date.now()
    this.state = 'on'
    this.feed.start(t)
    this.Floor('in')
    const emu = this.makeEmu()
    this.emu = emu
    emu.on((ev) => {
      const rec = ParseEvent(ev)
      if (rec) {
        this.feed.take(rec)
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
      if (this.link.drop()) {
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
        this.timers.push(realClock.after(t0 + sec * 1000 - Date.now(), () => this.end()))
      }
    }
  }

  // End the workout when its beats ran out; true once the member is off the
  // floor or stopped.
  poll(): boolean {
    if (this.state === 'on' && this.ended() && !this.emu?.up) {
      this.end()
    }
    return this.state === 'done' || this.state === 'stopped'
  }

  // End the workout now: the strap stops, the session and the floor mark end.
  end(): void {
    if (this.state === 'on' || this.state === 'waiting') {
      const was = this.state
      this.state = 'done'
      this.Halt()
      if (was === 'on') {
        this.feed.end(Date.now())
        this.Floor('out')
      }
    }
  }

  // Wait until every stream holds every record queued; record the reopens.
  async flush(): Promise<void> {
    try {
      await Promise.all([...Object.values(this.feed.logs), this.limitsLog].map((l) => l.flush()))
    } catch (e) {
      this.run.error = e instanceof Error ? e.message : String(e)
    }
    this.run.reopens = Object.values(this.feed.logs).reduce((n, l) => n + l.state.reopens, 0)
  }

  close(): void {
    this.feed.close()
    this.limitsLog.close()
    this.floor?.close()
    this.link.client.leave()
  }

  // The state of each log of the member, by stream name.
  logStates(): [string, LogState][] {
    return [...Object.entries(this.feed.logs), ['limits', this.limitsLog] as const].map(([n, l]) => [n, l.state])
  }

  // Records queued and records waiting in the outboxes.
  counts(): { queued: number; waiting: number; reopens: number } {
    const st = Object.values(this.feed.logs).map((l) => l.state)
    return { queued: st.reduce((n, s) => n + s.pushed, 0), waiting: st.reduce((n, s) => n + s.waiting, 0), reopens: st.reduce((n, s) => n + s.reopens, 0) }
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
    const send = (again: boolean) => {
      this.floor
        ?.publish([RawRecord(JSON.stringify(rec))])
        .catch((e) => {
          if (e instanceof ReopenedError && again) {
            send(false)
          }
        })
    }
    send(true)
  }
}

// Run the gym, and return what it did to each member.
export async function RunGym(o: GymOpts): Promise<MemberRun[]> {
  const members = Array.from({ length: o.n }, (_, i) => new Member(o, i))
  o.log(`sim.setup  members:${o.n}  club:${o.club}  home:${o.home}`)
  await Promise.all(members.map((m) => m.setup()))
  const r = new Rand(o.seed)
  const t0 = Date.now()
  const starts = members.map((m) => realClock.after(r.range(0, o.spreadSec * 1000), () => m.start(t0)))
  let last = 0
  for (;;) {
    await new Promise((done) => setTimeout(done, 1000))
    const now = Date.now()
    const deadline = o.sec > 0 && now - t0 >= o.sec * 1000
    const all = members.map((m) => m.poll()).every(Boolean)
    if (now - last >= 10000 || deadline || all) {
      last = now
      const c = members.map((m) => m.counts())
      const on = members.filter((m) => m.state === 'on').length
      o.log(
        `sim.status  sec:${Math.round((now - t0) / 1000)}  on:${on}  queued:${Sum(c, 'queued')}  waiting:${Sum(c, 'waiting')}  ` +
          `strap_drops:${members.reduce((n, m) => n + m.run.strapDrops.length, 0)}  x2_drops:${members.reduce((n, m) => n + m.run.x2Drops, 0)}  reopens:${Sum(c, 'reopens')}`,
      )
    }
    if (deadline || all) {
      break
    }
  }
  for (const s of starts) {
    s()
  }
  for (const m of members) {
    m.end()
  }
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
  await Promise.all(members.map((m) => m.flush()))
  clearInterval(report)
  for (const m of members) {
    m.close()
  }
  return members.map((m) => m.run)
}

function Sum<K extends string>(xs: Record<K, number>[], k: K): number {
  return xs.reduce((n, x) => n + x[k], 0)
}
