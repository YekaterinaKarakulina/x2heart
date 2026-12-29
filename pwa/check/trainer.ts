// pnpm check:trainer: play the gym into X2 and check that the trainer screen
// shows it live.
// 1. Start a local cluster (StartCluster), or take the X2 that --initdir or
//    --gw names (host:port or a ws://, wss://, http:// or https:// URL);
//    with --fake, serve the fake gateway (sim/fakegw.ts) on a WebSocket port
//    (sim/fakews.ts).
// 2. Start the dev server, relaying /.well-known/x2 to that gateway
//    (X2HEART_GW), and run the gym for --sec seconds (80) with 40 members:
//    gym03 climbs past its limit, gym05 loses skin contact at 30 s, gym07's
//    strap stops at 30 s, gym09 leaves the floor at 40 s, and the last three
//    members join at 25 s, when the floor is full.  Each member's zones and
//    alerts exist, empty, as the userprocs' runs create them.
// 3. Open the trainer screen in headless Chrome (/usr/bin/google-chrome)
//    through playwright-core.
// 4. Check that the screen shows one tile per member.
// 5. Check that each member who joined at 25 s shows a heart rate within
//    10 s, and that gym09's tile goes when gym09 leaves, with no reload.
// 6. Check that gym05 shows no skin contact, that gym07 turns silent, and
//    that gym03 shows an alert above its limit.
// 7. Check that every tile but gym05's and gym07's shows a heart rate: the
//    page holds 40 members' reads under the gateway's bound of 256 fetches a
//    session, which the fake gateway keeps too.  Take every live tile then; after the run, check that its
//    heart rate is one gym's member sent, that its zone is the one that heart
//    rate and the member's limits give under the default zone bounds, and
//    that it shows an alert exactly when the heart rate passes the limit.
// 8. Check that every tile but the stopped gym07's goes when the workouts
//    end, and stop the dev server, Chrome and the cluster the check started.
//
//   pnpm check:trainer [--fake | --initdir <dir> | --gw <host:port|url> --token <t> --env <e>]
//                      [--n 40] [--sec 80] [--port 5191] [--chrome /usr/bin/google-chrome] [--shot file.png]
import type { ChildProcess } from 'node:child_process'
import { chromium, type Page } from 'playwright-core'
import { ParseOpts, USAGE } from '../sim/args.ts'
import { MakeLink, StartCluster, InstanceTarget, type Cluster, type Target } from '../sim/cluster.ts'
import { ServeFake } from '../sim/fakews.ts'
import { RunGym, UserOf, type MemberRun } from '../sim/gym.ts'
import { TRAINER_DEFAULTS } from '../src/trainer/settings.ts'
import { PctOf, ZoneOf } from '../src/trainer/tile.ts'
import { DevServer } from './devserver.ts'

const OVER = 'gym03'
const NOCONTACT = 'gym05'
const STOP = 'gym07'
const LEAVE = 'gym09'

const argv = process.argv.slice(2)
const own = { port: '5191', chrome: '/usr/bin/google-chrome', shot: '' }
for (const k of Object.keys(own) as (keyof typeof own)[]) {
  const i = argv.indexOf(`--${k}`)
  if (i >= 0) {
    own[k] = argv[i + 1]
    argv.splice(i, 2)
  }
}
const { gym, target: named, values } = ParseOpts(argv, { sec: 80, spreadSec: 10, over: [OVER], expect: true }, false)
if (values.help) {
  console.log(`usage: pnpm check:trainer [options] [--port 5191] [--chrome <path>] [--shot <png>] [--keep]\n${USAGE}`)
  process.exit(0)
}
gym.nocontact = gym.nocontact.length ? gym.nocontact : [[NOCONTACT, 30]]
gym.stop = gym.stop.length ? gym.stop : [[STOP, 30]]
gym.leave = gym.leave.length ? gym.leave : [[LEAVE, 40]]
// the gym creates zones and alerts as the userprocs' runs do, so the page
// reads every stream of a live member
gym.empty = ['zones', 'alerts']
const JOIN_SEC = 25
const JOIN_WAIT_SEC = 10
gym.join = gym.join.length ? gym.join : [1, 2, 3].map((k): [string, number] => [UserOf(gym.n - k), JOIN_SEC])

let failures = 0
function Check(ok: boolean, what: string, why = ''): void {
  console.log(`trainer.check  ok:${ok ? 'Y' : 'N'}  ${what}${ok || !why ? '' : `  why:${why}`}`)
  failures += ok ? 0 : 1
}

// What one tile shows, off its data- attributes.  The function passed to the
// page names no function of its own, since tsx would wrap it in a helper the
// page lacks.
type Shown = { user: string; bpm: number | null; pct: number | null; zone: number | null; alert: string; state: string; text: string }

async function Read(page: Page): Promise<Shown[]> {
  return page.$$eval('.tile', (els) =>
    els.map((e) => {
      const d = (e as HTMLElement).dataset
      return {
        user: d.user ?? '',
        bpm: d.bpm ? Number(d.bpm) : null,
        pct: d.pct ? Number(d.pct) : null,
        zone: d.zone ? Number(d.zone) : null,
        alert: d.alert ?? '',
        state: d.state ?? '',
        text: (e as HTMLElement).innerText,
      }
    }),
  )
}

// Wait until PRED holds of the tiles, until the absolute time END; check
// WHAT, and return the tiles.
async function Until(page: Page, what: string, end: number, pred: (s: Shown[]) => boolean): Promise<Shown[]> {
  let s = await Read(page)
  while (!pred(s) && Date.now() < end) {
    await page.waitForTimeout(250)
    s = await Read(page)
  }
  const ok = pred(s)
  const shown = s.filter((t) => t.state !== 'live').concat(s.filter((t) => t.state === 'live'))
  Check(ok, what, `the page shows ${s.length} tiles: ${shown.slice(0, 12).map((t) => `${t.user}:${t.bpm}:${t.state}:${t.alert}`).join(' ')}`)
  return s
}

const tile = (s: Shown[], user: string) => s.find((t) => t.user === user)

let cluster: Cluster | null = null
let stopFake = () => {}
let vite: ChildProcess | null = null
const browser = await chromium.launch({ executablePath: own.chrome, headless: true })
try {
  let target: Target
  if (named) {
    target = named
  } else {
    cluster = StartCluster((l) => console.log(l))
    target = InstanceTarget(cluster.dir)
  }
  let gw: string
  let token = ''
  if ('fake' in target) {
    const served = await ServeFake(target.fake, 0)
    stopFake = served.stop
    gw = `127.0.0.1:${served.port}`
  } else {
    gw = target.gw
    token = target.token ?? ''
  }
  vite = await DevServer(gw, own.port)
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } })
  page.on('pageerror', (e) => console.log(`page error: ${e.message}`))
  // the page reads the members' homes where the gym writes them (--home)
  await page.addInitScript(
    ([t, home]) => {
      if (t) {
        localStorage.setItem('x2heart.token', t)
      }
      localStorage.setItem('x2heart.trainer', JSON.stringify({ home }))
    },
    [token, gym.home],
  )
  await page.goto(`http://127.0.0.1:${own.port}/#/trainer?club=${gym.club}`)

  const t0 = Date.now()
  const gymDone = RunGym({ ...gym, link: () => MakeLink(target), log: (l) => console.log(l) })
  // the checks of the live floor must end before the workouts do
  const end = t0 + gym.sec * 1000 - 3000
  let fewest = Infinity
  await Until(page, `the screen shows one tile per member: ${gym.n}`, end, (s) => {
    fewest = Math.min(fewest, s.length)
    return s.length === gym.n && new Set(s.map((t) => t.user)).size === gym.n
  })
  Check(fewest < gym.n, `members who joined added tiles with no reload: from ${fewest} tiles`)
  for (const [user, sec] of gym.join) {
    await Until(page, `${user}, who joined at ${sec} s, shows a heart rate within ${JOIN_WAIT_SEC} s`, t0 + (sec + JOIN_WAIT_SEC) * 1000, (s) => tile(s, user)?.state === 'live' && Boolean(tile(s, user)?.bpm))
  }
  await Until(page, `${LEAVE}'s tile goes when ${LEAVE} leaves the floor`, end, (s) => !tile(s, LEAVE) && s.length === gym.n - 1)
  await Until(page, `${NOCONTACT} shows no skin contact`, end, (s) => tile(s, NOCONTACT)?.state === 'no-contact' && /no skin contact/.test(tile(s, NOCONTACT)!.text))
  await Until(page, `${STOP} turns silent`, end, (s) => tile(s, STOP)?.state === 'silent' && /no data/.test(tile(s, STOP)!.text))
  await Until(page, `${OVER} shows an alert above its limit`, end, (s) => tile(s, OVER)?.alert === 'over_cap' && /above cap/.test(tile(s, OVER)!.text))
  const quiet = new Set([NOCONTACT, STOP])
  const snap = await Until(page, `every tile but ${NOCONTACT}'s and ${STOP}'s shows a heart rate`, end, (s) =>
    s.every((t) => quiet.has(t.user) || (t.state === 'live' && Boolean(t.bpm))),
  )
  if (own.shot) {
    await page.screenshot({ path: own.shot })
  }
  const text = await page.innerText('main')
  Check(!/diagnos|disease|allowed|forbidden|safe to/i.test(text), 'no text on the screen names a diagnosis or says which loads are allowed')

  const runs: MemberRun[] = await gymDone
  const byUser = new Map(runs.map((r) => [r.user, r]))
  const bad: string[] = []
  let checked = 0
  for (const t of snap.filter((t) => t.state === 'live' && t.bpm)) {
    const r = byUser.get(t.user)
    const sent = new Set(r?.expected.hr.map((x) => JSON.parse(x).bpm as number))
    const pct = r ? PctOf(t.bpm!, r.limits.hr_max) : null
    const zone = pct === null ? null : ZoneOf(pct, TRAINER_DEFAULTS.zonePct)
    const alert = r?.limits.hr_cap != null && t.bpm! > r.limits.hr_cap ? 'over_cap' : t.bpm! > (r?.limits.hr_max ?? Infinity) ? 'over_max' : ''
    if (!r || !sent.has(t.bpm!) || t.pct !== pct || t.zone !== zone || t.alert !== alert) {
      bad.push(`${t.user}: bpm ${t.bpm} pct ${t.pct} zone ${t.zone} alert ${t.alert || '-'}; want pct ${pct} zone ${zone} alert ${alert || '-'}${sent.has(t.bpm!) ? '' : ', a heart rate the member never sent'}`)
    }
    checked++
  }
  Check(checked > gym.n / 2 && bad.length === 0, `each live tile's zone and alert follow its heart rate and the member's limits: ${checked} tiles`, bad.slice(0, 5).join('; '))
  // a stopped strap ends no session, so its member stays on the floor, silent
  await Until(page, `every tile but ${STOP}'s goes when the workouts end`, Date.now() + 20000, (s) => s.length === 1 && tile(s, STOP)?.state === 'silent')
} catch (e) {
  Check(false, 'the run completed', e instanceof Error ? e.message : String(e))
} finally {
  await browser.close()
  vite?.kill()
  stopFake()
  if (cluster && !values.keep) {
    cluster.stop()
  }
}
console.log(`trainer.check  ${failures ? `FAILED: ${failures} checks` : 'passed'}`)
process.exit(failures ? 1 : 0)
