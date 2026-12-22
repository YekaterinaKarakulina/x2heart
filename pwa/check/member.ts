// pnpm check:member: check that the member's workout summary page shows each
// workout of the member's summary stream.
// 1. With --fake, serve the fake gateway (sim/fakegw.ts) on a WebSocket port
//    (sim/fakews.ts) and write three hand-made summary records into the
//    member's stream: a full one, one with every nullable value null, and one
//    that ended by timeout.  With --gw or --initdir, write nothing: read the
//    last 50 records of the member's summary stream there.
// 2. Start the dev server, relaying /.well-known/x2 to that gateway, and open
//    #/member?user=<u> in headless Chrome (/usr/bin/google-chrome), with no
//    token.
// 3. Check that the page lists each workout once, newest first, with its
//    duration, TRIMP and kcal, and that the detail shows the newest.
// 4. Click each workout; check that the detail shows its minutes in zones,
//    heart rate, kcal, TRIMP and drop, the reason of each null value, and the
//    timeout note of a workout that ended by timeout.
// 5. With --fake, append a workout; check that it shows at the top with no
//    reload.
// 6. Check that no text on the page names a diagnosis or judges a value.
//
//   pnpm check:member [--fake | --initdir <dir> | --gw <host:port|url> [--token <t>] --env <e>]
//                     [--user member01] [--home /home] [--port 5193]
//                     [--chrome /usr/bin/google-chrome] [--shot file.png]
// --gw with no token logs in anonymously, as the demo's screens do.
import type { ChildProcess } from 'node:child_process'
import { chromium, type Page } from 'playwright-core'
import { Admin } from '../lib_x2cli/admin'
import { RawRecord, RawText, type Client } from '../lib_x2cli/client'
import { Reader } from '../lib_x2cli/reader'
import { openWriter } from '../lib_x2cli/writer'
import { ParseOpts, USAGE } from '../sim/args.ts'
import { MakeLink } from '../sim/cluster.ts'
import { ServeFake } from '../sim/fakews.ts'
import { BACK, Minutes, NULL_TEXT, WorkoutOf, type WorkoutSum } from '../src/member/summary.ts'
import { DevServer } from './devserver.ts'

const argv = process.argv.slice(2)
const own = { port: '5193', chrome: '/usr/bin/google-chrome', shot: '', user: 'member01', home: '/home' }
for (const k of Object.keys(own) as (keyof typeof own)[]) {
  const i = argv.indexOf(`--${k}`)
  if (i >= 0) {
    own[k] = argv[i + 1]
    argv.splice(i, 2)
  }
}
const { target, values } = ParseOpts(argv, {}, false)
if (values.help || !target) {
  console.log(`usage: pnpm check:member (--fake | --initdir <dir> | --gw <gw> --env <e>) [--user member01] [--home /home] [--port 5193] [--chrome <path>] [--shot <png>]\n${USAGE}`)
  process.exit(values.help ? 0 : 2)
}
const { user, home } = own
const fake = 'fake' in target

let failures = 0
function Check(ok: boolean, what: string, why = ''): void {
  console.log(`member.check  ok:${ok ? 'Y' : 'N'}  ${what}${ok || !why ? '' : `  why:${why}`}`)
  failures += ok ? 0 : 1
}

const MIN = 60000
const now = Date.now()
const day = 24 * 60 * MIN
// The hand-made records of --fake: a full workout two days back, one with
// every nullable value null yesterday, one that ended by timeout today, and
// the one appended while the page shows.
const MADE = [
  { sess: 'chk-full', beg: now - 2 * day, end: now - 2 * day + 60 * MIN, zone_s: [300, 900, 1500, 800, 100], bpm_avg: 128, bpm_max: 162, kcal: 612.4, trimp: 131, drop_60s: 31, ended: 'session', src: 'summary-v1' },
  { sess: 'chk-null', beg: now - day, end: now - day + 25 * MIN, zone_s: null, bpm_avg: 101, bpm_max: 120, kcal: null, trimp: null, drop_60s: null, ended: 'session', src: 'summary-v1' },
  { sess: 'chk-timeout', beg: now - 3 * 3600000, end: now - 3 * 3600000 + 42 * MIN, zone_s: [600, 600, 600, 300, 0], bpm_avg: 120, bpm_max: 150, kcal: 380, trimp: 61, drop_60s: null, ended: 'timeout', src: 'summary-v1' },
]
const LATE = { sess: 'chk-late', beg: now - 30 * MIN, end: now - 5 * MIN, zone_s: [120, 300, 600, 420, 60], bpm_avg: 135, bpm_max: 171, kcal: 290, trimp: 52.6, drop_60s: 27, ended: 'session', src: 'summary-v1' }

type Shown = Record<string, string>
const Rows = (page: Page) => page.$$eval('tr.workout', (els) => els.map((e) => ({ ...(e as HTMLElement).dataset, text: (e as HTMLElement).innerText }) as Record<string, string>))
const DetailOf = (page: Page) => page.$eval('.detail', (e) => ({ ...(e as HTMLElement).dataset, text: (e as HTMLElement).innerText }) as Record<string, string>)
const R = (x: number | null) => (x === null ? '' : String(Math.round(x)))

// Wait until PRED holds of the page's rows, until WAITMS passes; check WHAT.
async function UntilRows(page: Page, what: string, waitMs: number, pred: (rows: Shown[]) => boolean): Promise<Shown[]> {
  const end = Date.now() + waitMs
  let rows = await Rows(page)
  while (!pred(rows) && Date.now() < end) {
    await page.waitForTimeout(200)
    rows = await Rows(page)
  }
  Check(pred(rows), what, JSON.stringify(rows.map((r) => r.sess)))
  return rows
}

// Check that ROW shows workout W.
function CheckRow(row: Shown | undefined, w: WorkoutSum): void {
  const ok = !!row && row.beg === String(w.beg) && row.min === String(Minutes(w.end - w.beg)) && row.trimp === R(w.trimp) && row.kcal === R(w.kcal)
  Check(ok, `the list shows ${w.sess}: ${Minutes(w.end - w.beg)} min, TRIMP ${R(w.trimp) || '—'}, kcal ${R(w.kcal) || '—'}`, JSON.stringify(row))
}

// Click workout W in the list; check that the detail shows its values.
async function CheckDetail(page: Page, w: WorkoutSum): Promise<void> {
  await page.click(`tr.workout[data-sess="${w.sess}"]`)
  await page.waitForSelector(`.detail[data-sess="${w.sess}"]`, { timeout: 5000 })
  const d = await DetailOf(page)
  const zoneMin = w.zoneS?.map((s) => Minutes(s * 1000)).join(',') ?? ''
  const same = d.zoneMin === zoneMin && d.bpmAvg === R(w.bpmAvg) && d.bpmMax === R(w.bpmMax) && d.kcal === R(w.kcal) && d.trimp === R(w.trimp) && d.drop === R(w.drop60s) && d.ended === w.ended
  Check(same, `the detail of ${w.sess} shows zones ${zoneMin || '—'}, heart rate ${R(w.bpmAvg)}/${R(w.bpmMax)}, kcal, TRIMP, drop ${R(w.drop60s) || '—'}`, JSON.stringify(d))
  const texts: [boolean, string][] = [
    [w.zoneS === null, NULL_TEXT.zones],
    [w.kcal === null, NULL_TEXT.kcal],
    [w.drop60s === null, NULL_TEXT.drop],
    [w.ended === 'timeout', 'The strap stopped sending'],
  ]
  for (const [want, text] of texts) {
    Check(d.text.includes(text) === want, `the detail of ${w.sess} ${want ? 'says' : 'leaves out'} "${text}"`)
  }
  if (w.zoneS) {
    const segs = await page.$$eval('.detail .zbar span', (els) => els.map((e) => e.className))
    const want = w.zoneS.flatMap((s, i) => (s > 0 ? [`zone${i + 1}`] : []))
    Check(segs.join() === want.join(), `the zone bar of ${w.sess} has a part per zone with time: ${segs.join()}`)
  }
}

// The workouts of the last BACK records of stream PATH.
async function ReadBack(client: Client, path: string): Promise<WorkoutSum[]> {
  const reader = new Reader(client, path, (ev) => [ev.eof > BACK ? ev.eof - BACK : 0n, ev.eof])
  const got = new Map<string, WorkoutSum>()
  for (let m = await reader.next(); m; m = await reader.next()) {
    try {
      const w = WorkoutOf(JSON.parse(RawText(m.payload) ?? ''))
      if (w) {
        got.set(w.sess, w)
      }
    } catch {
      // no JSON: no workout
    }
  }
  return [...got.values()].sort((a, b) => b.beg - a.beg)
}

let stopFake = () => {}
let vite: ChildProcess | null = null
const browser = await chromium.launch({ executablePath: own.chrome, headless: true })
const link = MakeLink(target)
try {
  await link.ready
  const path = `${home}/${user}/heart/summary`
  let gw: string
  let want: WorkoutSum[]
  if ('fake' in target) {
    const admin = new Admin(link.client)
    try {
      for (const d of [home, `${home}/${user}`, `${home}/${user}/heart`]) {
        await admin.createDir(d).catch(() => {})
      }
      await admin.createStream(path).catch(() => {})
    } finally {
      admin.close()
    }
    const w = await openWriter(link.client, path, 'append')
    await w.publish(MADE.map((r) => RawRecord(JSON.stringify(r))))
    await w.sync()
    w.close()
    const served = await ServeFake(target.fake, 0)
    stopFake = served.stop
    gw = `127.0.0.1:${served.port}`
    want = MADE.map((r) => WorkoutOf(r)!).sort((a, b) => b.beg - a.beg)
  } else {
    gw = target.gw
    want = await ReadBack(link.client, path)
    Check(want.length > 0, `${path} holds workouts: ${want.length}`)
  }
  vite = await DevServer(gw, own.port)
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => console.log(`page error: ${e.message}`))
  const q = new URLSearchParams({ user, ...(home === '/home' ? {} : { home }) })
  await page.goto(`http://127.0.0.1:${own.port}/#/member?${q}`)
  await page.waitForSelector('.member')
  const stored = await page.evaluate(() => ({ hash: location.hash, user: localStorage.getItem('x2heart.user') }))
  Check(stored.hash.includes(`user=${user}`) && stored.user === null, 'the address keeps the member and the page stores no login')

  const rows = await UntilRows(page, `the page lists the ${want.length} workouts newest first`, 20000, (rs) => rs.length === want.length && rs.every((r, i) => r.sess === want[i].sess))
  for (const w of want) {
    CheckRow(rows.find((r) => r.sess === w.sess), w)
  }
  if (want.length) {
    Check((await DetailOf(page)).sess === want[0].sess, `the detail shows the newest workout, ${want[0].sess}, at first`)
  }
  for (const w of want) {
    await CheckDetail(page, w)
  }
  if (fake) {
    const w = await openWriter(link.client, path, 'append')
    await w.publish([RawRecord(JSON.stringify(LATE))])
    await w.sync()
    w.close()
    const late = WorkoutOf(LATE)!
    const after = await UntilRows(page, 'a workout written while the page shows comes first with no reload', 10000, (rs) => rs.length === want.length + 1 && rs[0].sess === late.sess)
    CheckRow(after[0], late)
    await CheckDetail(page, late)
  }
  if (own.shot) {
    await page.screenshot({ path: own.shot, fullPage: true })
  }
  const text = await page.innerText('main')
  Check(!/diagnos|disease|allowed|forbidden|safe to|good|bad|poor|excellent|healthy/i.test(text), 'no text on the page names a diagnosis or judges a value')
} catch (e) {
  Check(false, 'the run completed', e instanceof Error ? e.message : String(e))
} finally {
  link.client.leave()
  await browser.close()
  vite?.kill()
  stopFake()
}
console.log(`member.check  ${failures ? `FAILED: ${failures} checks` : 'passed'}`)
process.exit(failures ? 1 : 0)
