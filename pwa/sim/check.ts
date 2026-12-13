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
// 6. Check that each member's session stream ends with an end time and that
//    the limits stream ends with the member's limits.
// 7. Stop the cluster the check started, unless --keep.
import { RawText } from '../lib_x2cli/client'
import { Reader } from '../lib_x2cli/reader'
import { ParseOpts, USAGE } from './args.ts'
import { MakeLink, StartCluster, InstanceTarget, type Cluster, type Target } from './cluster.ts'
import { RunGym, type MemberRun } from './gym.ts'
import { FEED_STREAMS } from '../src/feed.ts'
import type { Client } from '../lib_x2cli/client'

const { gym, target: named, values } = ParseOpts(process.argv.slice(2), { sec: 180, spreadSec: 30, strapDropsPerHour: 30, x2DropsPerHour: 30 }, false)
if (values.help) {
  console.log(`usage: pnpm sim:check [options] [--keep]\n${USAGE}\n  --keep                leave the cluster the check started running`)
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

async function Verify(client: Client, runs: MemberRun[]): Promise<void> {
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
  }))
  for (const s of FEED_STREAMS) {
    Check(!bad[s], `every ${s} stream holds each record the feed queued once, in order`, bad[s])
  }
  Check(nodown.length === 0, 'every sensor stream holds a link down record for each strap drop', nodown.join(','))
  Check(noend.length === 0, 'every session stream ends with an end time', noend.join(','))
  Check(nolimits.length === 0, "every limits stream ends with the member's limits", nolimits.join(','))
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
  const runs = await RunGym({ ...gym, link: () => MakeLink(target), log })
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
