// The member's progress (docs/design.md, section 10, item 5), the view
// #/member?user=<u>&view=progress: the weekly load of each of the last 90
// days, the workouts of each of the last 13 spans of 7 days, and the
// heart-rate drop 60 s after the last load of each workout of the last 90
// days with the median of 30 and of 90 days.  The view states the
// measurements only.  Each chart carries its values in data- attributes for
// pnpm check:member.
import { useEffect, useState } from 'react'
import type { Client } from '../../lib_x2cli/client'
import { DayOf, MemberLoad, PROGRESS_BACK, Recovery, SHORT_DAYS, SPAN_DAYS, WeekCounts, WeeklyLoad, type RecoverySpan } from '../member/progress.ts'
import { MemberSummary, NULL_TEXT } from '../member/summary.ts'

const W = 600
const H = 140

function DayText(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

// A value as a whole number, or with one decimal when it holds a half.
export function Num1(x: number): string {
  return String(Math.round(x * 10) / 10)
}

// Bars of VALUES, oldest first, from 0 to the largest; LABELS name the first
// and the last bar.
function Bars({ values, first, last, top }: { values: number[]; first: string; last: string; top?: (v: number, i: number) => string }) {
  const hi = Math.max(1, ...values)
  const bw = W / Math.max(1, values.length)
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        {values.map((v, i) => (v > 0 ? <rect key={i} x={i * bw + bw * 0.1} width={bw * 0.8} y={H - (v / hi) * H} height={(v / hi) * H} /> : null))}
      </svg>
      <div className="axis">
        <span>{Math.round(hi)}</span>
        <span>0</span>
      </div>
      {top && (
        <div className="tops">
          {values.map((v, i) => (
            <span key={i}>{top(v, i)}</span>
          ))}
        </div>
      )}
      <div className="xaxis">
        <span>{first}</span>
        <span>{last}</span>
      </div>
    </>
  )
}

function SpanRow({ s }: { s: RecoverySpan }) {
  return (
    <tr className="span" data-days={s.days} data-n={s.drops.length} data-median={s.median === null ? '' : Num1(s.median)} data-no-drop={s.noDrop}>
      <td>last {s.days} days</td>
      <td>{s.drops.length}</td>
      <td>{s.median === null ? '—' : `${Num1(s.median)} bpm`}</td>
      <td>{s.noDrop}</td>
    </tr>
  )
}

export function ProgressView({ client, home, user }: { client: Client; home: string; user: string }) {
  const [sum, setSum] = useState<MemberSummary | null>(null)
  const [load, setLoad] = useState<MemberLoad | null>(null)
  const [, setDraw] = useState(0)
  useEffect(() => {
    const draw = () => setDraw((n) => n + 1)
    const s = new MemberSummary(client, home, user, draw, PROGRESS_BACK)
    const l = new MemberLoad(client, home, user, draw)
    setSum(s)
    setLoad(l)
    return () => {
      s.stop()
      l.stop()
    }
  }, [client, home, user])

  const now = Date.now()
  const today = DayOf(now)
  const workouts = sum?.workouts ?? []
  const days = WeeklyLoad(load?.loads ?? [], today)
  const weeks = WeekCounts(workouts, today)
  const long = Recovery(workouts, now, SPAN_DAYS)
  const short = Recovery(workouts, now, SHORT_DAYS)
  const noTrimp = workouts.filter((w) => w.beg >= now - SPAN_DAYS * 864e5 && w.trimp === null).length
  const x = (t: number) => ((t - (now - SPAN_DAYS * 864e5)) / (SPAN_DAYS * 864e5)) * W
  const dropHi = Math.max(60, ...long.drops.map((d) => d.drop))
  const y = (v: number) => H - (Math.max(0, v) / dropHi) * H
  const state = sum && load ? (sum.status.state === 'live' && load.status.state === 'live' ? 'live' : sum.status.state === 'failed' || load.status.state === 'failed' ? 'failed' : 'reading') : 'reading'
  return (
    <div className="progress-view" data-state={state}>
      {sum?.status.state === 'failed' && <div className="note">No workouts of {user} yet: {sum.status.why}</div>}
      {load?.status.state === 'failed' && <div className="note">No load of {user} yet: {load.status.why}</div>}

      <figure className="chart load" data-days={days.map((d) => `${d.day}:${Math.round(d.trimp7d)}`).join(',')}>
        <figcaption>
          Weekly load: the TRIMP of each day and the 6 days before it, last {SPAN_DAYS} days. Last 7 days: <b className="now">{Math.round(days[days.length - 1].trimp7d)}</b>
        </figcaption>
        <Bars values={days.map((d) => d.trimp7d)} first={DayText(days[0].day)} last={DayText(today)} />
      </figure>
      {noTrimp > 0 && (
        <div className="note no-trimp" data-n={noTrimp}>
          {noTrimp} {noTrimp === 1 ? 'workout' : 'workouts'} of the last {SPAN_DAYS} days with no TRIMP: {NULL_TEXT.zones}.
        </div>
      )}

      <figure className="chart weeks" data-weeks={weeks.map((w) => `${w.end}:${w.n}`).join(',')}>
        <figcaption>Workouts in each 7 days, last {weeks.length} weeks</figcaption>
        <Bars values={weeks.map((w) => w.n)} first={`${DayText(weeks[0].beg)}–${DayText(weeks[0].end)}`} last={`${DayText(weeks[weeks.length - 1].beg)}–${DayText(today)}`} top={(v) => String(v)} />
      </figure>

      <figure className="chart drops" data-drops={long.drops.map((d) => `${d.sess}:${Math.round(d.drop)}`).join(',')}>
        <figcaption>Heart-rate drop 60 s after the last load of each workout, bpm, last {SPAN_DAYS} days</figcaption>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          {short.median !== null && <line className="m30" x1={x(now - SHORT_DAYS * 864e5)} x2={W} y1={y(short.median)} y2={y(short.median)} />}
          {long.median !== null && <line className="m90" x1={0} x2={W} y1={y(long.median)} y2={y(long.median)} />}
          {long.drops.map((d) => (
            <circle key={d.sess} cx={x(d.beg)} cy={y(d.drop)} r={2.5} />
          ))}
        </svg>
        <div className="axis">
          <span>{Math.round(dropHi)}</span>
          <span>0</span>
        </div>
        <div className="xaxis">
          <span>{DayText(DayOf(now - SPAN_DAYS * 864e5))}</span>
          <span>{DayText(today)}</span>
        </div>
      </figure>
      <table className="spans">
        <thead>
          <tr>
            <th>Span</th>
            <th>Workouts with a drop</th>
            <th>Median drop</th>
            <th>Workouts with {NULL_TEXT.drop}</th>
          </tr>
        </thead>
        <tbody>
          <SpanRow s={short} />
          <SpanRow s={long} />
        </tbody>
      </table>
      <div className="note">
        The lines mark the median of the last {SHORT_DAYS} days (from {DayText(DayOf(now - SHORT_DAYS * 864e5))}) and of the last {SPAN_DAYS} days.
      </div>

      <h3>Morning HRV and resting heart rate</h3>
      <div className="note hrv">No morning measurement exists yet.</div>
    </div>
  )
}
