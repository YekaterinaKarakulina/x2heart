// The member page, #/member?user=<u>, with two views: the workout summary
// (docs/design.md, section 10, item 4), and with &view=progress the member's
// progress (progress.tsx, item 5).  The workout summary shows the
// workouts of the member's summary stream, newest first, and the chosen one:
// duration, minutes in zones 1-5, average and max heart rate, kcal, TRIMP and
// the heart-rate drop 60 s after the last load.  The member comes from
// #/member?user=<u>, else from the sensor page's login (x2heart.user).  The
// page states the measurements only.  Each row and the detail carry their
// values in data- attributes for pnpm check:member.
import { useEffect, useState } from 'react'
import { DurationText, MemberSummary, Minutes, NULL_TEXT, type WorkoutSum } from '../member/summary.ts'
import { USER_KEY } from '../sensor/login.ts'
import type { Client } from '../../lib_x2cli/client'
import type { PageProps } from '../x2'
import { ProgressView } from './progress'

const USER_RE = /^[a-z0-9][a-z0-9_.-]*$/i

function HashQuery(): URLSearchParams {
  return new URLSearchParams(location.hash.split('?')[1] ?? '')
}

function DateText(t: number): string {
  return new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
}

function TimeText(t: number): string {
  return new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

function Round(x: number | null): string {
  return x === null ? '' : String(Math.round(x))
}

function Row({ w, cur, pick }: { w: WorkoutSum; cur: boolean; pick: () => void }) {
  return (
    <tr className={cur ? 'workout cur' : 'workout'} data-sess={w.sess} data-beg={w.beg} data-min={Minutes(w.end - w.beg)} data-trimp={Round(w.trimp)} data-kcal={Round(w.kcal)} onClick={pick}>
      <td>{DateText(w.beg)}</td>
      <td>{TimeText(w.beg)}</td>
      <td>{DurationText(w.end - w.beg)}</td>
      <td>{w.trimp === null ? '—' : Round(w.trimp)}</td>
      <td>{w.kcal === null ? '—' : Round(w.kcal)}</td>
    </tr>
  )
}

function Detail({ w }: { w: WorkoutSum }) {
  const zoneMin = w.zoneS?.map((s) => Minutes(s * 1000)) ?? null
  const zoneSum = w.zoneS?.reduce((a, b) => a + b, 0) ?? 0
  return (
    <section
      className="detail"
      data-sess={w.sess}
      data-min={Minutes(w.end - w.beg)}
      data-zone-min={zoneMin?.join(',') ?? ''}
      data-bpm-avg={Round(w.bpmAvg)}
      data-bpm-max={Round(w.bpmMax)}
      data-kcal={Round(w.kcal)}
      data-trimp={Round(w.trimp)}
      data-drop={Round(w.drop60s)}
      data-ended={w.ended}
    >
      <h2>
        {DateText(w.beg)}, {TimeText(w.beg)}–{TimeText(w.end)}
      </h2>
      <div className="facts">
        <div>
          <span className="k">Duration</span> {DurationText(w.end - w.beg)}
        </div>
        <div>
          <span className="k">Heart rate</span> {w.bpmAvg === null ? '—' : `average ${Round(w.bpmAvg)} bpm, max ${Round(w.bpmMax)} bpm`}
        </div>
        <div>
          <span className="k">Calories</span> {w.kcal === null ? NULL_TEXT.kcal : `${Round(w.kcal)} kcal`}
        </div>
        <div>
          <span className="k">TRIMP</span> {w.trimp === null ? NULL_TEXT.zones : Round(w.trimp)}
        </div>
        <div>
          <span className="k">Heart-rate drop 60 s after the last load</span> {w.drop60s === null ? NULL_TEXT.drop : `${Round(w.drop60s)} bpm`}
        </div>
      </div>
      <h3>Time in zones</h3>
      {w.zoneS === null || zoneMin === null ? (
        <div className="note">{NULL_TEXT.zones}</div>
      ) : (
        <>
          <div className="zbar">
            {w.zoneS.map((s, i) => (s > 0 ? <span key={i} className={`zone${i + 1}`} style={{ flexGrow: s }} title={`zone ${i + 1}: ${zoneMin[i]} min`} /> : null))}
            {zoneSum === 0 && <span className="zone0" style={{ flexGrow: 1 }} />}
          </div>
          <div className="zlegend">
            {zoneMin.map((m, i) => (
              <span key={i}>
                <i className={`zone${i + 1}`} /> zone {i + 1}: {m} min
              </span>
            ))}
          </div>
        </>
      )}
      {w.ended === 'timeout' && <div className="note timeout">The strap stopped sending: the workout ends at its last record.</div>}
    </section>
  )
}

// The workouts of USER's summary stream, the list and the chosen one.
function WorkoutsView({ client, home, user }: { client: Client; home: string; user: string }) {
  const [sum, setSum] = useState<MemberSummary | null>(null)
  const [pick, setPick] = useState<string | null>(null)
  const [, setDraw] = useState(0)
  useEffect(() => {
    setPick(null)
    const s = new MemberSummary(client, home, user, () => setDraw((n) => n + 1))
    setSum(s)
    return () => s.stop()
  }, [client, user, home])

  const list = sum?.workouts ?? []
  const cur = list.find((w) => w.sess === pick) ?? list[0] ?? null
  return (
    <div className="workouts-view" data-state={sum?.status.state ?? ''} data-n={list.length}>
      {sum?.status.state === 'failed' && <div className="note">No workouts of {user} yet: {sum.status.why}</div>}
      {sum?.status.state === 'live' && list.length === 0 && <div className="note">No workouts of {user} yet. A workout shows about 2 minutes after it ends.</div>}
      {list.length > 0 && (
        <div className="cols">
          <table className="workouts">
            <thead>
              <tr>
                <th>Date</th>
                <th>Start</th>
                <th>Duration</th>
                <th>TRIMP</th>
                <th>kcal</th>
              </tr>
            </thead>
            <tbody>
              {list.map((w) => (
                <Row key={w.sess} w={w} cur={w === cur} pick={() => setPick(w.sess)} />
              ))}
            </tbody>
          </table>
          {cur && <Detail w={cur} />}
        </div>
      )}
    </div>
  )
}

export function MemberPage({ client }: PageProps) {
  const query = HashQuery()
  const user = query.get('user') || localStorage.getItem(USER_KEY) || ''
  const home = query.get('home') || '/home'
  const view = query.get('view') === 'progress' ? 'progress' : 'workouts'
  const [typed, setTyped] = useState(user)
  const ok = USER_RE.test(user)
  useEffect(() => setTyped(user), [user])

  const go = (change: (q: URLSearchParams) => void) => {
    const q = HashQuery()
    change(q)
    location.hash = `#/member?${q}`
  }
  const show = () => go((q) => q.set('user', typed.trim()))
  const tab = (v: string, title: string) => (
    <a className={`tab ${v}${v === view ? ' cur' : ''}`} href="#" onClick={(e) => (e.preventDefault(), go((q) => (v === 'progress' ? q.set('view', v) : q.delete('view'))))}>
      {title}
    </a>
  )
  return (
    <div className="member" data-user={user} data-view={view}>
      <div className="form">
        <label>
          Member <input value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && show()} />
        </label>
        <button onClick={show}>Show</button>
        <span className="tabs">
          {tab('workouts', 'Workouts')}
          {tab('progress', 'Progress')}
        </span>
      </div>
      {!ok && <div className="note">Enter the member name.</div>}
      {ok && client && view === 'workouts' && <WorkoutsView key={`${home}/${user}`} client={client} home={home} user={user} />}
      {ok && client && view === 'progress' && <ProgressView key={`${home}/${user}`} client={client} home={home} user={user} />}
    </div>
  )
}
