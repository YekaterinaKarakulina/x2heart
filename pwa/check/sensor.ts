// pnpm check:sensor: drive the sensor page with an emulated strap behind a
// fake Web Bluetooth, and check that the strap's records reach X2 once each
// and that the trainer screen shows the member.
// 1. Start a local cluster (StartCluster), or take the X2 that --initdir or
//    --gw names; with --fake, serve the fake gateway (sim/fakegw.ts) on a
//    WebSocket port (sim/fakews.ts).
// 2. Start the dev server, relaying /.well-known/x2 to that gateway, and open
//    the sensor page in headless Chrome (/usr/bin/google-chrome) with
//    check/fakebt.ts as navigator.bluetooth, through the login link
//    #/sensor?club=<c>&user=<u>&token=<t>.
// 3. Check that the link stored the user and the token and left the address
//    bar.
// 4. Tap Connect strap; check that the page asked for the Heart Rate service,
//    connected, and shows a heart rate.
// 5. Check that the trainer screen shows a live tile for the member.
// 6. Tap Drop link, then take the strap out of reach for 4 s; check that the
//    link goes down and comes back up each time.
// 7. After --sec seconds (30) of the workout, tap End workout; check that the
//    page reports every record in X2, that the member's tile goes, and that
//    the page links to the member's workouts.
// 8. Read back the hr, sensor and session streams from the eof the page
//    opened them at; check that each holds every record the page queued
//    once, in order, that the sensor stream holds a link down record for each
//    drop and the end, that the session ends with an end time, and that the
//    member's last floor mark is "out".
//
//   pnpm check:sensor [--fake | --initdir <dir> | --gw <host:port|url> --token <t> --env <e>]
//                     [--user phone01] [--club sim] [--sec 30] [--port 5192]
//                     [--chrome /usr/bin/google-chrome] [--shot file.png]
// With --gw, --token is the member's token, which the page logs in with; the
// root token never goes into the page.
import type { ChildProcess } from 'node:child_process'
import path from 'node:path'
import { buildSync } from 'esbuild'
import { chromium, type Page } from 'playwright-core'
import { RawText, type Client } from '../lib_x2cli/client'
import { Reader } from '../lib_x2cli/reader'
import { ParseOpts, USAGE } from '../sim/args.ts'
import { MakeLink, StartCluster, InstanceTarget, type Cluster, type Target } from '../sim/cluster.ts'
import { ServeFake } from '../sim/fakews.ts'
import { FEED_STREAMS } from '../src/feed.ts'
import { DevServer } from './devserver.ts'

const HRS = '0000180d-0000-1000-8000-00805f9b34fb'

const argv = process.argv.slice(2)
const own = { port: '5192', chrome: '/usr/bin/google-chrome', shot: '', user: 'phone01' }
for (const k of Object.keys(own) as (keyof typeof own)[]) {
  const i = argv.indexOf(`--${k}`)
  if (i >= 0) {
    own[k] = argv[i + 1]
    argv.splice(i, 2)
  }
}
const { gym, target: named, values } = ParseOpts(argv, { sec: 30 }, false)
if (values.help) {
  console.log(`usage: pnpm check:sensor [options] [--user phone01] [--port 5192] [--chrome <path>] [--shot <png>] [--keep]\n${USAGE}`)
  process.exit(0)
}
const user = own.user
const club = gym.club

let failures = 0
function Check(ok: boolean, what: string, why = ''): void {
  console.log(`sensor.check  ok:${ok ? 'Y' : 'N'}  ${what}${ok || !why ? '' : `  why:${why}`}`)
  failures += ok ? 0 : 1
}

// The page's state, off the data- attributes of .sensor.
type Shown = Record<string, string>
async function Read(page: Page): Promise<Shown> {
  return page.$eval('.sensor', (e) => ({ ...(e as HTMLElement).dataset }) as Record<string, string>)
}

// Wait until PRED holds of the page's state, until WAITMS passes; check WHAT.
async function Until(page: Page, what: string, waitMs: number, pred: (s: Shown) => boolean): Promise<Shown> {
  const end = Date.now() + waitMs
  let s = await Read(page)
  while (!pred(s) && Date.now() < end) {
    await page.waitForTimeout(100)
    s = await Read(page)
  }
  const ok = pred(s)
  Check(ok, what, JSON.stringify(s))
  return s
}

// Wait until the trainer screen's tile of the member is in STATE, or gone
// with null; check WHAT.
async function UntilTile(page: Page, what: string, waitMs: number, state: string | null): Promise<void> {
  const end = Date.now() + waitMs
  const get = () => page.$$eval('.tile', (els, u) => els.filter((e) => (e as HTMLElement).dataset.user === u).map((e) => (e as HTMLElement).dataset.state ?? ''), user)
  let got = await get()
  const ok = () => (state === null ? got.length === 0 : got.length === 1 && got[0] === state)
  while (!ok() && Date.now() < end) {
    await page.waitForTimeout(250)
    got = await get()
  }
  Check(ok(), what, `tiles of ${user}: ${JSON.stringify(got)}`)
}

// The texts of the records of stream PATH from seqno BEG, or from LAST
// records before the eof, to its eof.
async function ReadBack(client: Client, path: string, beg: bigint | null, last = 5000n): Promise<string[]> {
  const reader = new Reader(client, path, (ev) => [beg ?? (ev.eof > last ? ev.eof - last : 0n), ev.eof])
  const ret: string[] = []
  for (let m = await reader.next(); m; m = await reader.next()) {
    ret.push(RawText(m.payload) ?? '?')
  }
  return ret
}

const fakeBt = buildSync({
  entryPoints: [path.join(import.meta.dirname, 'fakebt.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  write: false,
}).outputFiles[0].text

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
  let token = 'check.secret' // the fake gateway admits every token
  if ('fake' in target) {
    const served = await ServeFake(target.fake, 0)
    stopFake = served.stop
    gw = `127.0.0.1:${served.port}`
  } else {
    gw = target.gw
    token = target.token ?? ''
  }
  vite = await DevServer(gw, own.port)
  const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 } })
  await ctx.addInitScript({ content: fakeBt })
  await ctx.addInitScript(() => {
    const pushed: Record<string, string[]> = { hr: [], sensor: [], session: [] }
    ;(window as unknown as { pushed: typeof pushed }).pushed = pushed
    window.addEventListener('x2heart:push', (e) => {
      const d = (e as CustomEvent<{ stream: string; text: string }>).detail
      pushed[d.stream].push(d.text)
    })
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log(`page error: ${e.message}`))
  const q = new URLSearchParams({ club, user, token })
  await page.goto(`http://127.0.0.1:${own.port}/#/sensor?${q}`)
  await page.waitForSelector('.sensor')

  const login = await page.evaluate(() => ({ hash: location.hash, token: localStorage.getItem('x2heart.token'), user: localStorage.getItem('x2heart.user') }))
  Check(login.token === token && login.user === user, 'the login link stored the user and the token')
  Check(!/token|user=/.test(login.hash) && /club=/.test(login.hash), `the address bar keeps the club and drops the login: ${login.hash}`)
  await page.waitForSelector('.bar .link.live', { timeout: 20000 })

  await page.click('button.connect')
  const t0 = Date.now()
  await Until(page, 'the page connects the strap and shows a heart rate', 20000, (s) => s.phase === 'on' && s.link === 'up' && Number(s.bpm) > 0)
  const req = await page.evaluate(() => (window as unknown as { fakeStrap: { requests: { filters: { services: string[] }[] }[] } }).fakeStrap.requests)
  Check(req.length === 1 && req[0].filters.some((f) => f.services.includes(HRS)), 'the page asked for a strap with the Heart Rate service')

  const trainer = await ctx.newPage()
  await trainer.goto(`http://127.0.0.1:${own.port}/#/trainer?club=${club}`)
  await UntilTile(trainer, `the trainer screen shows a live tile for ${user}`, 20000, 'live')

  await page.waitForTimeout(3000)
  await page.click('button.drop')
  await Until(page, 'Drop link takes the link down', 5000, (s) => s.link === 'down')
  await Until(page, 'the link comes back up after Drop link', 15000, (s) => s.link === 'up')
  await page.waitForTimeout(3000)
  await page.evaluate(() => (window as unknown as { fakeStrap: { drop: (ms: number) => void } }).fakeStrap.drop(4000))
  await Until(page, 'the strap out of reach takes the link down', 5000, (s) => s.link === 'down')
  await Until(page, 'the link comes back up when the strap is in reach again', 15000, (s) => s.link === 'up')
  const connects = await page.evaluate(() => (window as unknown as { fakeStrap: { connects: number } }).fakeStrap.connects)
  Check(connects === 3, `the strap connected once and reconnected twice: ${connects} connects`)

  await page.waitForTimeout(Math.max(0, t0 + gym.sec * 1000 - Date.now()))
  if (own.shot) {
    await page.screenshot({ path: own.shot })
  }
  const text = await page.innerText('main')
  Check(!/diagnos|disease|allowed|forbidden|safe to/i.test(text), 'no text on the page names a diagnosis or says which loads are allowed')
  await page.click('button.end')
  const ended = await Until(page, 'End workout ends with every record in X2', 15000, (s) => s.phase === 'ended' && s.queued !== '' && s.queued === s.synced)
  await UntilTile(trainer, `${user}'s tile goes when the workout ends`, 15000, null)
  const sumLink = await page.$eval('.summary-link a', (a) => (a as HTMLAnchorElement).getAttribute('href')).catch(() => null)
  Check(sumLink === `#/member?user=${user}`, `the ended workout links to the member's workouts: ${sumLink}`)

  const pushed = await page.evaluate(() => (window as unknown as { pushed: Record<string, string[]> }).pushed)
  const link = MakeLink(target)
  await link.ready
  const dir = `/home/${user}/heart`
  for (const s of FEED_STREAMS) {
    const got = await ReadBack(link.client, `${dir}/${s}`, BigInt(ended[`first${s[0].toUpperCase()}${s.slice(1)}`]))
    const want = pushed[s]
    const same = got.length === want.length && got.every((g, i) => g === want[i])
    Check(same && want.length > 0, `the ${s} stream holds each record the page queued once, in order: ${want.length} records`, `got ${got.length}`)
  }
  const sensor = pushed.sensor.map((t) => JSON.parse(t))
  // a sensor record carries the link with every change of contact or battery too
  const moves = sensor.filter((r, i) => r.link !== (i ? sensor[i - 1].link : 'down')).map((r) => r.link)
  const downs = moves.filter((l) => l === 'down').length
  const ups = moves.filter((l) => l === 'up').length
  Check(downs === 3 && ups === 3, `the sensor stream holds a link record for each connect, drop and the end: ${ups} up, ${downs} down`)
  const sess = pushed.session.map((t) => JSON.parse(t))
  Check(sess.length === 2 && sess[1].end !== null && sess[1].end >= sess[0].beg, 'the session stream ends with an end time')
  const marks = (await ReadBack(link.client, `/club/${club}/floor`, null)).map((t) => JSON.parse(t)).filter((m) => m.user === user)
  Check(marks.at(-1)?.event === 'out' && marks.at(-2)?.event === 'in', `${user}'s last floor marks are in, then out`, JSON.stringify(marks.slice(-2)))
  link.client.leave()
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
console.log(`sensor.check  ${failures ? `FAILED: ${failures} checks` : 'passed'}`)
process.exit(failures ? 1 : 0)
