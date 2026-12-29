// pnpm sim:check: run the gym with both kinds of drops on, read every stream
// back and check that no record is lost or duplicated.
// 1. Start a local cluster (StartCluster), or take the X2 that --initdir, --gw
//    or --fake names.
// 2. Run the gym for --sec seconds (180) with 40 members, each strap dropping
//    its link and each member's X2 connection dropping 30 times an hour.
// 3. Check that the drops happened: some strap drops, some X2 drops, and some
//    reopens that made an append log send again from the stream's eof.
// 4. Read back the hr, sensor and session streams of every member from the eof
//    the run opened them at, and check that each holds every record the feed
//    queued exactly once, in order.
// 5. Check that each member's sensor stream holds a link "down" record at the
//    time of each strap drop.
// 6. Check that each member's session stream ends with an end time, that the
//    limits and profile streams end with the member's limits and profile, and
//    that the member's last mark on the floor is "out"; with --continuous, a
//    crashed gym's member (step 7) too.
// 7. With --continuous, check that a member a crashed gym left on the floor
//    got marked out at the start, that each member who left the floor got a
//    successor in its slot, that the floor held at least 80 % of --n members
//    on average once it filled, and that two visits of one member played
//    different workouts.
// 8. With --hours, check that the floor stayed empty while the club was
//    closed, that the floor's mean of each hour of the first day came near
//    what the club's plan puts on the floor then, that the plan of 28 days
//    came near the hourly target,
//    that the gym played every visit the club's plan holds for the run and no
//    other, and that the plan gives each member --week visits in each of 8
//    weeks, never a hard one the day after a visit.
// 9. Stop the cluster the check started, unless --keep.
// The first member to start drops its strap at second 5 of its workout and its
// X2 connection at second 7, so a short run sees each kind of drop.
// With --term <s>, the check sends itself SIGTERM at second s, and the gym
// ends every workout on the floor as a stopped demo gym does.
import { RawText } from '../lib_x2cli/client'
import { Reader } from '../lib_x2cli/reader'
import { ParseOpts, USAGE } from './args.ts'
import { MakeLink, StartCluster, InstanceTarget, type Cluster, type Target } from './cluster.ts'
import { ClubOf, PoolSize, RunGym, StopSignal, UserOf, type FloorTick, type MemberRun } from './gym.ts'
import { Admin } from '../lib_x2cli/admin'
import { RawRecord } from '../lib_x2cli/client'
import { openWriter } from '../lib_x2cli/writer'
import { FEED_STREAMS } from '../src/feed.ts'
import type { Client } from '../lib_x2cli/client'

const { gym, target: named, values } = ParseOpts(process.argv.slice(2), { sec: 180, spreadSec: 30, strapDropsPerHour: 30, x2DropsPerHour: 30, firstDropSec: 5, expect: true }, false)
if (values.help) {
  console.log(
    `usage: pnpm sim:check [options] [--keep] [--term <s>]\n${USAGE}\n  --keep                leave the cluster the check started running\n` +
      '  --term <s>            send the check SIGTERM at second s of the run',
  )
  process.exit(0)
}

let failures = 0
function Check(ok: boolean, what: string, why = ''): void {
  console.log(`sim.check  ok:${ok ? 'Y' : 'N'}  ${what}${ok || !why ? '' : `  why:${why}`}`)
  failures += ok ? 0 : 1
}

// The texts of the records of stream PATH from seqno BEG to its eof.
async function ReadBack(client: Client, path: string, beg: bigint): Promise<string[]> {
  const reader = new Reader(client, path, (ev) => [beg, ev.eof])
  const ret: string[] = []
  for (let m = await reader.next(); m; m = await reader.next()) {
    ret.push(RawText(m.payload) ?? '?')
  }
  return ret
}

// Why GOT differs from WANT, or '' when they are equal: the first index where
// they part, and what each holds there.
function Diff(got: string[], want: string[]): string {
  for (let i = 0; i < Math.max(got.length, want.length); i++) {
    if (got[i] !== want[i]) {
      const dup = got[i] !== undefined && want.indexOf(got[i]) >= 0 && want.indexOf(got[i]) < i
      return `at ${i} of ${want.length}: ${dup ? 'duplicate' : got[i] === undefined ? 'missing' : 'differs'}: got ${got[i] ?? 'nothing'}, want ${want[i] ?? 'nothing'}`
    }
  }
  return ''
}

// The floor of the run: each tick once the floor first held --n members, and
// the last tick, at the stop.
const ticks: FloorTick[] = []
let lastTick: FloorTick | null = null
function Observe(t: FloorTick): void {
  lastTick = t
  if (ticks.length || t.on === gym.n || gym.hours) {
    ticks.push(t)
  }
}

// The continuous mode's checks of the floor and the visits.
function VerifyContinuous(runs: MemberRun[]): void {
  const sum = (f: (r: MemberRun) => number) => runs.reduce((n, r) => n + f(r), 0)
  const visits = sum((r) => r.visits)
  const leaves = sum((r) => r.leaves)
  const t = lastTick ?? { on: 0, waiting: 0, leaving: 0, pausing: 0, sec: 0 }
  // a slot's leave has a successor unless the stop came in its pause, its next setup, or its flush
  const open = t.pausing + t.waiting + t.leaving
  Check(leaves > 0 && visits === gym.n + leaves - open, `each member who left the floor got a successor: ${visits} visits, ${leaves} leaves, ${open} slots between visits at the stop`)
  const mean = ticks.reduce((n, x) => n + x.on, 0) / Math.max(1, ticks.length)
  const fewest = Math.min(...ticks.map((x) => x.on))
  Check(ticks.length > 0 && mean >= 0.8 * gym.n, `the floor held about ${gym.n} members: ${mean.toFixed(1)} on average, ${fewest} at the fewest, over ${ticks.length} s`)
  const again = runs.filter((r) => r.workouts.length > 1)
  const same = again.filter((r) => new Set(r.workouts).size < r.workouts.length).map((r) => r.user)
  Check(again.length > 0 && same.length === 0, `two visits of one member played different workouts: ${again.length} members visited twice or more`, same.join(','))
}

// The club mode's checks of the floor and the plan.
function VerifyClub(runs: MemberRun[]): void {
  const club = ClubOf(gym)
  const pool = PoolSize(gym)
  const [open, close] = gym.hours!
  const clocks = ticks.map((t) => t.clock!)
  // a visit may run a little past the close, by the time its client took to get ready
  const closed = ticks.filter((t) => {
    const h = club.hourOf(t.clock!)
    return h < open || h >= close + 0.25
  })
  const most = Math.max(0, ...closed.map((t) => t.on))
  Check(closed.length > 0 && most === 0, `the floor stayed empty while the club was closed: ${closed.length} s closed, ${most} members at the most`)
  // the members the plan puts on the floor in each local hour of DAYS, a mean per day
  const planned = (days: number[]) => {
    const on = new Array(24).fill(0)
    for (const d of days) {
      for (const v of club.day(d, pool)) {
        for (let m = 0; m < v.min; m++) {
          on[Math.floor(club.hourOf(v.t + m * 60000))] += 1 / 60 / days.length
        }
      }
    }
    return on
  }
  // the mean of each local hour the run saw, against the plan of the day
  const byHour = new Map<number, number[]>()
  for (const t of ticks) {
    const h = Math.floor(club.hourOf(t.clock!))
    byHour.set(h, [...(byHour.get(h) ?? []), t.on])
  }
  const day = club.dayOf(clocks[0])
  const plan = planned([day])
  const hours = [...byHour.keys()].filter((h) => h >= open && h < close && club.dayOf(ticks.find((t) => Math.floor(club.hourOf(t.clock!)) === h)!.clock!) === day).sort((a, b) => a - b)
  const mean = (h: number) => byHour.get(h)!.reduce((a, b) => a + b, 0) / byHour.get(h)!.length
  const Off = (got: (h: number) => number, want: number[], hs: number[]) =>
    (100 * hs.reduce((n, h) => n + Math.abs(got(h) - want[h]), 0)) / Math.max(1, hs.reduce((n, h) => n + want[h], 0))
  console.log(`sim.check  floor by hour, mean/plan: ${hours.map((h) => `${h}:${mean(h).toFixed(1)}/${plan[h].toFixed(1)}`).join(' ')}`)
  const offDay = Off(mean, plan, hours)
  Check(hours.length >= close - open - 1 && offDay <= 20, `the floor followed the plan of the day: off by ${offDay.toFixed(0)} % over ${hours.length} hours`)
  // the plan of four weeks, against the target
  const target = club.hourly(pool)
  const month = planned(Array.from({ length: 28 }, (_, j) => day + j))
  const open24 = Array.from({ length: close - open }, (_, j) => open + j)
  const offMonth = Off((h) => month[h], target, open24)
  console.log(`sim.check  plan of 28 days by hour, mean/target: ${open24.map((h) => `${h}:${month[h].toFixed(1)}/${target[h].toFixed(1)}`).join(' ')}`)
  Check(offMonth <= 15, `the plan of 28 days followed the hourly target: off by ${offMonth.toFixed(0)} %`)
  // the visits the plan holds for the run, past its first minutes and before the last workout could end
  const from = clocks[0] + 30 * 60000
  const to = clocks[clocks.length - 1] - (gym.minutes[1] + 15) * 60000
  const want2 = new Set<string>()
  for (let d = club.dayOf(clocks[0]); d <= club.dayOf(clocks[clocks.length - 1]); d++) {
    for (const v of club.day(d, pool)) {
      if (v.t >= from && v.t <= to) {
        want2.add(`${v.member}@${v.t}`)
      }
    }
  }
  const got = new Set(runs.flatMap((r, i) => r.arrivals.map((t) => `${i}@${t}`)))
  const missed = [...want2].filter((k) => !got.has(k))
  const any = new Set<string>()
  for (let d = club.dayOf(clocks[0]) - 1; d <= club.dayOf(clocks[clocks.length - 1]); d++) {
    for (const v of club.day(d, pool)) {
      any.add(`${v.member}@${v.t}`)
    }
  }
  const extra = [...got].filter((k) => !any.has(k))
  Check(want2.size > 0 && missed.length === 0 && extra.length === 0, `the gym played the club's plan: ${got.size} visits, ${want2.size} planned in the window`, `missed ${missed.slice(0, 5).join(',')} played unplanned ${extra.slice(0, 5).join(',')}`)
  // the plan of 8 weeks from the run's
  const week0 = club.weekOf(club.dayOf(clocks[0])).week
  const counts: number[] = []
  const hard: string[] = []
  for (let i = 0; i < pool; i++) {
    for (let w = week0; w < week0 + 8; w++) {
      const days = club.memberWeek(i, w)
      counts.push(days.reduce((n, d) => n + d.length, 0))
      const before = club.memberWeek(i, w - 1)
      days.forEach((d, j) => {
        const prev = j > 0 ? days[j - 1].length > 0 : before[6].length > 0
        for (const v of d) {
          if (v.easy !== prev) {
            hard.push(`${UserOf(i, pool)}@${v.t}`)
          }
        }
      })
    }
  }
  const [lo, hi] = gym.week
  const per = (k: number) => counts.filter((c) => c === k).length
  Check(
    counts.every((c) => c >= lo && c <= hi),
    `the plan gives each member ${lo}-${hi} visits a week: ${Array.from({ length: hi - lo + 1 }, (_, j) => `${lo + j}:${per(lo + j)}`).join(' ')} member-weeks`,
  )
  Check(hard.length === 0, 'the plan makes a visit the day after a visit easy, and every other visit hard', hard.slice(0, 5).join(','))
}

// The last floor mark of each member, by user.
async function LastMarks(client: Client): Promise<Map<string, string>> {
  const ret = new Map<string, string>()
  for (const text of await ReadBack(client, `/club/${gym.club}/floor`, 0n)) {
    try {
      const m = JSON.parse(text)
      ret.set(m.user, m.event)
    } catch {
      // a mark of another writer that is no JSON
    }
  }
  return ret
}

// Leave USER on the floor, as a gym that crashed does.
async function LeaveOnFloor(client: Client, user: string): Promise<void> {
  const admin = new Admin(client)
  try {
    for (const d of ['/club', `/club/${gym.club}`]) {
      await admin.createDir(d)
    }
    await admin.createStream(`/club/${gym.club}/floor`)
  } finally {
    admin.close()
  }
  const floor = await openWriter(client, `/club/${gym.club}/floor`, 'lane')
  await floor.publish([RawRecord(JSON.stringify({ t: Date.now(), user, dev: 'polar-h10:CRASHED', event: 'in' }))])
  await floor.sync()
  floor.close()
}

async function Verify(client: Client, all: MemberRun[]): Promise<void> {
  // a member of a continuous run's pool who never got ready wrote nothing
  const runs = all.filter((r) => r.first.hr >= 0n)
  const sum = (f: (r: MemberRun) => number) => runs.reduce((n, r) => n + f(r), 0)
  Check(runs.every((r) => !r.error), 'every member flushed its streams', runs.find((r) => r.error)?.error)
  Check(sum((r) => r.strapDrops.length) > 0, `straps dropped their link: ${sum((r) => r.strapDrops.length)} drops`)
  Check(sum((r) => r.x2Drops) > 0, `X2 connections dropped: ${sum((r) => r.x2Drops)} drops`)
  Check(sum((r) => r.reopens) > 0, `append logs sent again from the eof after a reopen: ${sum((r) => r.reopens)} reopens`)
  let records = 0
  const bad: Record<string, string> = {}
  const nodown: string[] = []
  const noend: string[] = []
  const nolimits: string[] = []
  const noprofile: string[] = []
  // the members read back at once, so the latency of the fake gateway adds up once
  await Promise.all(runs.map(async (r) => {
    const got = Object.fromEntries(await Promise.all(FEED_STREAMS.map(async (s) => [s, await ReadBack(client, `${r.dir}/${s}`, r.first[s])] as const)))
    for (const s of FEED_STREAMS) {
      records += got[s].length
      const why = Diff(got[s], r.expected[s])
      if (why && !bad[s]) {
        bad[s] = `${r.dir}/${s} ${why}`
      }
    }
    const downs = got.sensor.map((t) => JSON.parse(t)).filter((x) => x.link === 'down').map((x) => x.t as number)
    if (!r.strapDrops.every((t) => downs.some((d) => Math.abs(d - t) <= 50))) {
      nodown.push(r.user)
    }
    const last = got.session.length ? JSON.parse(got.session[got.session.length - 1]) : null
    if (r.expected.session.length && !(last && last.end !== null)) {
      noend.push(r.user)
    }
    const limits = await ReadBack(client, `${r.dir}/limits`, 0n)
    if (limits[limits.length - 1] !== JSON.stringify(r.limits)) {
      nolimits.push(r.user)
    }
    const profile = await ReadBack(client, `${r.dir}/profile`, 0n)
    if (profile[profile.length - 1] !== JSON.stringify(r.profile)) {
      noprofile.push(r.user)
    }
  }))
  const marks = await LastMarks(client)
  const notout = all.filter((r) => (r.visits > 0 || marks.has(r.user)) && marks.get(r.user) !== 'out').map((r) => r.user)
  for (const s of FEED_STREAMS) {
    Check(!bad[s], `every ${s} stream holds each record the feed queued once, in order`, bad[s])
  }
  Check(nodown.length === 0, 'every sensor stream holds a link down record for each strap drop', nodown.join(','))
  Check(noend.length === 0, 'every session stream ends with an end time', noend.join(','))
  Check(nolimits.length === 0, "every limits stream ends with the member's limits", nolimits.join(','))
  Check(noprofile.length === 0, "every profile stream ends with the member's profile", noprofile.join(','))
  Check(notout.length === 0, 'the last floor mark of every member is out', notout.join(','))
  if (gym.hours) {
    VerifyClub(all)
  } else if (gym.continuous) {
    VerifyContinuous(all)
  }
  console.log(`sim.check  records:${records}  members:${runs.length}`)
}

let cluster: Cluster | null = null
const log = (l: string) => console.log(l)
try {
  let target: Target
  if (named) {
    target = named
  } else {
    cluster = StartCluster(log)
    target = InstanceTarget(cluster.dir)
  }
  if (gym.continuous || gym.hours) {
    // the last member of the pool, left on the floor by a crashed gym, must get marked out
    const link = MakeLink(target)
    await link.ready
    const pool = PoolSize(gym)
    await LeaveOnFloor(link.client, UserOf(pool - 1, gym.hours ? pool : 0))
    link.client.leave()
  }
  const signal = StopSignal()
  if (values.term !== undefined) {
    setTimeout(() => process.kill(process.pid, 'SIGTERM'), Number(values.term) * 1000)
  }
  const runs = await RunGym({ ...gym, link: () => MakeLink(target), log, signal, observe: Observe })
  if (values.term !== undefined) {
    Check(signal.aborted, `the gym stopped at SIGTERM, at second ${values.term}`)
  }
  const link = MakeLink(target)
  await link.ready
  await Verify(link.client, runs)
  link.client.leave()
} catch (e) {
  Check(false, 'the run completed', e instanceof Error ? e.message : String(e))
} finally {
  if (cluster && !values.keep) {
    cluster.stop()
  }
}
console.log(`sim.check  ${failures ? `FAILED: ${failures} checks` : 'passed'}`)
process.exit(failures ? 1 : 0)
