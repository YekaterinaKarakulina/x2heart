// pnpm check:member: check that the member page shows each workout of the
// member's summary stream, and the progress of its summary and load streams.
// 1. With --fake, serve the fake gateway (sim/fakegw.ts) on a WebSocket port
//    (sim/fakews.ts) and write hand-made summary records into the member's
//    stream, each with its load record: a full one, one with every nullable
//    value null, one that ended by timeout, and a history over 14 weeks, one
//    workout outside the 90 days.  With --gw or --initdir, write nothing:
//    read the last 50 records of the member's summary stream there.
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
// 6. Open the progress view; check that it shows the weekly load of each of
//    the last 90 days, the workouts of each of 13 spans of 7 days, and each
//    workout's drop with the medians and counts of 30 and 90 days, against
//    the last 1000 records of summary and load.
// 7. With --fake, append a workout and its load; check that the progress view
//    shows them with no reload.
// 8. Check that no text on either view names a diagnosis or judges a value.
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
import { LoadOf, PROGRESS_BACK, type LoadRec } from '../src/member/progress.ts'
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
// The history of --fake: a workout on each of these days back, at 08:00 UTC,
// a second at 18:00 on day 4; day 93 lies outside the 90 days and counts in
// the weekly load of their first days.  Every fifth has no drop.
const UTC0 = Date.parse(new Date(now).toISOString().slice(0, 10))
const HIST = [93, 85, 80, 76, 70, 66, 61, 55, 50, 47, 41, 36, 33, 29, 25, 22, 18, 15, 11, 8, 6, 4, 4].map((k, i) => {
  const beg = UTC0 - k * day + (i === 22 ? 18 : 8) * 3600000
  const min = 30 + (i * 13) % 50
  return { sess: `chk-h${String(i).padStart(2, '0')}`, beg, end: beg + min * MIN, zone_s: [300, 600, 600, 300, 0], bpm_avg: 125, bpm_max: 160, kcal: 400, trimp: 40 + (i * 37) % 90, drop_60s: i % 5 === 4 ? null : 20 + (i * 7) % 25, ended: 'session', src: 'summary-v1' }
})
const LATE = { sess: 'chk-late', beg: now - 30 * MIN, end: now - 5 * MIN, zone_s: [120, 300, 600, 420, 60], bpm_avg: 135, bpm_max: 171, kcal: 290, trimp: 52.6, drop_60s: 27, ended: 'session', src: 'summary-v1' }
// The workout appended while the progress view shows.
const LATE2 = { sess: 'chk-late2', beg: now - 20 * MIN, end: now - 2 * MIN, zone_s: [60, 300, 500, 200, 20], bpm_avg: 131, bpm_max: 166, kcal: 210, trimp: 47, drop_60s: 44, ended: 'session', src: 'summary-v1' }
type Made = (typeof MADE)[number]

// The load records trimp writes for summaries RS in order, on top of DAILY,
// the TRIMP of each UTC day so far.
function LoadsOf(rs: Made[], daily: Map<string, number>): object[] {
  const out: object[] = []
  for (const r of rs) {
    if (r.trimp === null) {
      continue
    }
    const d = DayStr(r.beg)
    daily.set(d, (daily.get(d) ?? 0) + r.trimp)
    let sum = 0
    for (let k = 0; k < 7; k++) {
      sum += daily.get(DayStr(Date.parse(d) - k * day)) ?? 0
    }
    out.push({ sess: r.sess, day: d, trimp: daily.get(d), trimp_7d: sum, src: 'trimp-edwards-v1' })
  }
  return out
}
const DayStr = (t: number) => new Date(t).toISOString().slice(0, 10)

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

// The JSON objects of the last N records of stream PATH, in order.
async function ReadObjs(client: Client, path: string, n: bigint): Promise<Record<string, unknown>[]> {
  const reader = new Reader(client, path, (ev) => [ev.eof > n ? ev.eof - n : 0n, ev.eof])
  const out: Record<string, unknown>[] = []
  for (let m = await reader.next(); m; m = await reader.next()) {
    try {
      out.push(JSON.parse(RawText(m.payload) ?? ''))
    } catch {
      // no JSON: no record
    }
  }
  return out
}

// The workouts of the last N records of stream PATH, newest first.
async function ReadBack(client: Client, path: string, n = BACK): Promise<WorkoutSum[]> {
  const got = new Map<string, WorkoutSum>()
  for (const r of await ReadObjs(client, path, n)) {
    const w = WorkoutOf(r)
    if (w) {
      got.set(w.sess, w)
    }
  }
  return [...got.values()].sort((a, b) => b.beg - a.beg)
}

// What the progress view shows, as its data- attributes give it.
type ProgressShown = { load: string; now: string; weeks: string; drops: string; spans: string; noTrimp: string; hrv: string }

// What the progress view should show at time AT of the member's last
// PROGRESS_BACK summary and load records, computed here apart from the page:
// a day's weekly load is its last load record's trimp_7d, else the sum of the
// daily trimp of the last load record of each of its 7 days.
async function ExpectProgress(client: Client, base: string, at: number): Promise<ProgressShown> {
  const ws = await ReadBack(client, `${base}/summary`, PROGRESS_BACK)
  const loads = (await ReadObjs(client, `${base}/load`, PROGRESS_BACK)).map(LoadOf).filter((l): l is LoadRec => !!l)
  const bySess = new Map<string, LoadRec>()
  for (const l of loads) {
    bySess.set(l.sess, l)
  }
  const last = new Map<string, LoadRec>()
  for (const l of bySess.values()) {
    last.set(l.day, l)
  }
  const today = Date.parse(DayStr(at))
  const days: string[] = []
  for (let i = 89; i >= 0; i--) {
    const d = DayStr(today - i * day)
    let v = last.get(d)?.trimp7d
    if (v === undefined) {
      v = 0
      for (let k = 0; k < 7; k++) {
        v += last.get(DayStr(today - (i + k) * day))?.trimp ?? 0
      }
    }
    days.push(`${d}:${Math.round(v)}`)
  }
  const weeks: string[] = []
  for (let i = 12; i >= 0; i--) {
    const end = today - 7 * i * day
    weeks.push(`${DayStr(end)}:${ws.filter((w) => w.beg >= end - 6 * day && w.beg < end + day).length}`)
  }
  const inSpan = (n: number) => ws.filter((w) => w.beg >= at - n * day && w.beg <= at).sort((a, b) => a.beg - b.beg)
  const span = (n: number) => {
    const ds = inSpan(n).filter((w) => w.drop60s !== null).map((w) => w.drop60s!)
    const s = [...ds].sort((a, b) => a - b)
    const med = !s.length ? '' : String(Math.round((s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) * 10) / 10)
    return `${n}:${ds.length}:${med}:${inSpan(n).length - ds.length}`
  }
  const noTrimp = inSpan(90).filter((w) => w.trimp === null).length
  return {
    load: days.join(','),
    now: days[days.length - 1].split(':')[1],
    weeks: weeks.join(','),
    drops: inSpan(90).flatMap((w) => (w.drop60s === null ? [] : [`${w.sess}:${Math.round(w.drop60s)}`])).join(','),
    spans: [span(30), span(90)].join(' '),
    noTrimp: noTrimp ? String(noTrimp) : '',
    hrv: 'No morning measurement exists yet.',
  }
}

// The data- attributes of the progress view; the function holds no inner
// function, which tsx would wrap in a __name the page lacks.
const ShownProgress = (page: Page): Promise<ProgressShown> =>
  page.$eval('.progress-view', (e) => ({
    load: (e.querySelector('.chart.load') as HTMLElement | null)?.dataset.days ?? '',
    now: (e.querySelector('.chart.load .now') as HTMLElement | null)?.innerText ?? '',
    weeks: (e.querySelector('.chart.weeks') as HTMLElement | null)?.dataset.weeks ?? '',
    drops: (e.querySelector('.chart.drops') as HTMLElement | null)?.dataset.drops ?? '',
    spans: [...e.querySelectorAll('tr.span')].map((r) => `${(r as HTMLElement).dataset.days}:${(r as HTMLElement).dataset.n}:${(r as HTMLElement).dataset.median}:${(r as HTMLElement).dataset.noDrop}`).join(' '),
    noTrimp: (e.querySelector('.no-trimp') as HTMLElement | null)?.dataset.n ?? '',
    hrv: (e.querySelector('.hrv') as HTMLElement | null)?.innerText ?? '',
  }))

// Wait until the progress view shows what the streams under BASE hold, until
// WAITMS passes, reading them again each second, since a live gym writes on;
// check each part, as WHAT names the moment.
async function CheckProgress(page: Page, client: Client, base: string, what: string, waitMs: number): Promise<ProgressShown> {
  const end = Date.now() + waitMs
  let want = await ExpectProgress(client, base, Date.now())
  let got = await ShownProgress(page)
  while (JSON.stringify(want) !== JSON.stringify(got) && Date.now() < end) {
    await page.waitForTimeout(1000)
    want = await ExpectProgress(client, base, Date.now())
    got = await ShownProgress(page)
  }
  const parts: [keyof ProgressShown, string][] = [
    ['load', 'the weekly load of each of the last 90 days'],
    ['now', `the weekly load of the last 7 days, ${want.now}`],
    ['weeks', 'the workouts of each of 13 spans of 7 days'],
    ['drops', `the drop of each workout of the last 90 days (${want.drops.split(',').filter(Boolean).length})`],
    ['spans', `the drops, medians and no-drop counts of 30 and 90 days, ${want.spans}`],
    ['noTrimp', `the workouts with no TRIMP, ${want.noTrimp || 0}`],
    ['hrv', 'the line that no morning measurement exists'],
  ]
  for (const [k, text] of parts) {
    Check(want[k] === got[k], `${what}: the progress view shows ${text}`, `want ${want[k]} got ${got[k]}`)
  }
  return want
}

// Append records RS to stream PATH.
async function Append(client: Client, path: string, rs: object[]): Promise<void> {
  const w = await openWriter(client, path, 'append')
  await w.publish(rs.map((r) => RawRecord(JSON.stringify(r))))
  await w.sync()
  w.close()
}

// Create stream PATH, which may exist.
async function CreateStream(client: Client, path: string): Promise<void> {
  const admin = new Admin(client)
  try {
    await admin.createStream(path).catch(() => {})
  } finally {
    admin.close()
  }
}

// The TRIMP of each UTC day of the hand-made load so far.
const daily = new Map<string, number>()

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
    await CreateStream(link.client, `${home}/${user}/heart/load`)
    const made = [...HIST, ...MADE].sort((a, b) => a.beg - b.beg)
    await Append(link.client, path, made)
    await Append(link.client, `${home}/${user}/heart/load`, LoadsOf(made, daily))
    const served = await ServeFake(target.fake, 0)
    stopFake = served.stop
    gw = `127.0.0.1:${served.port}`
    want = made.map((r) => WorkoutOf(r)!).sort((a, b) => b.beg - a.beg)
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
    await Append(link.client, path, [LATE])
    await Append(link.client, `${home}/${user}/heart/load`, LoadsOf([LATE], daily))
    const late = WorkoutOf(LATE)!
    const after = await UntilRows(page, 'a workout written while the page shows comes first with no reload', 10000, (rs) => rs.length === want.length + 1 && rs[0].sess === late.sess)
    CheckRow(after[0], late)
    await CheckDetail(page, late)
  }
  if (own.shot) {
    await page.screenshot({ path: own.shot, fullPage: true })
  }
  let text = await page.innerText('main')
  await page.click('.tabs a.progress')
  await page.waitForSelector('.progress-view[data-state="live"]', { timeout: 20000 })
  Check((await page.evaluate(() => location.hash)).includes('view=progress'), 'the Progress tab opens #/member?...&view=progress')
  const base = `${home}/${user}/heart`
  const shown = await CheckProgress(page, link.client, base, fake ? 'the hand-made history' : `the records of ${user}`, 20000)
  if (!fake) {
    console.log(`member.check  weekly load of ${user} over the last 7 days: ${shown.now}; workouts of the last 13 spans of 7 days: ${shown.weeks}`)
  }
  if (fake) {
    await Append(link.client, path, [LATE2])
    await Append(link.client, `${base}/load`, LoadsOf([LATE2], daily))
    await CheckProgress(page, link.client, base, 'a workout and its load written while the view shows, with no reload', 10000)
  }
  text += await page.innerText('main')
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
