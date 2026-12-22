// The sensor page: the member's chest strap over Web Bluetooth, its heart rate
// and RR written to X2 (docs/design.md, sections 2, 6 and 10).  Connect picks
// a strap that offers the Heart Rate service, starts the workout and holds
// the link; Drop link cuts it, so the reconnect runs; End workout ends the
// session and marks the member out of the club's floor.  The page carries its
// state in data- attributes for pnpm check:sensor, and announces each record
// the feed queues as an x2heart:push event on window.
import { useEffect, useRef, useState } from 'react'
import { Workout, type WorkoutCounts } from '../sensor/workout.ts'
import { TOKEN_KEY, USER_KEY } from '../sensor/login.ts'
import type { StrapRecord } from '../strap/parse.ts'
import type { Strap } from '../strap/strap.ts'
import { BrowserBluetooth, PickStrap } from '../strap/webbt.ts'
import type { PageProps } from '../x2'

// The span of time the charts show.
const WINDOW_MS = 5 * 60_000

type Phase = 'idle' | 'picking' | 'starting' | 'on' | 'ending' | 'ended'
type StrapState = { link: 'connecting' | 'up' | 'down'; contact: boolean | null; battery: number | null; bpm: number | null }
type Sample = { t: number; bpm: number; rrMs: number[] }

const LINK_TEXT: Record<StrapState['link'], string> = {
  connecting: 'connecting',
  up: 'strap connected',
  down: 'strap out of range',
}

const USER_RE = /^[a-z0-9][a-z0-9_.-]*$/i

// A line of heart rate or dots of RR over the last WINDOW_MS.
function Chart({ title, pts, lo, hi, dots, now }: { title: string; pts: [number, number][]; lo: number; hi: number; dots: boolean; now: number }) {
  const W = 600
  const H = 140
  const x = (t: number) => ((t - (now - WINDOW_MS)) / WINDOW_MS) * W
  const y = (v: number) => H - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * H
  const shown = pts.filter(([t]) => t >= now - WINDOW_MS)
  return (
    <figure className="chart">
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        {dots ? (
          shown.map(([t, v], i) => <circle key={i} cx={x(t)} cy={y(v)} r={1.6} />)
        ) : (
          <polyline points={shown.map(([t, v]) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} />
        )}
      </svg>
      <div className="axis">
        <span>{hi}</span>
        <span>{lo}</span>
      </div>
    </figure>
  )
}

export function SensorPage({ client, link }: PageProps) {
  const [user, setUser] = useState(() => localStorage.getItem(USER_KEY) ?? '')
  const [club, setClub] = useState(() => new URLSearchParams(location.hash.split('?')[1] ?? '').get('club') || 'sim')
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')
  const [dev, setDev] = useState('')
  const [st, setSt] = useState<StrapState>({ link: 'connecting', contact: null, battery: null, bpm: null })
  const [counts, setCounts] = useState<WorkoutCounts | null>(null)
  const [now, setNow] = useState(Date.now())
  const workout = useRef<Workout | null>(null)
  const strap = useRef<Strap | null>(null)
  const samples = useRef<Sample[]>([])
  const hasBt = BrowserBluetooth() !== null
  const hasToken = !!localStorage.getItem(TOKEN_KEY)

  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now())
      if (workout.current) {
        setCounts(workout.current.counts)
      }
    }, 1000)
    // a closed page still ends its workout, as far as the socket lets it
    const onHide = () => void workout.current?.end(0)
    window.addEventListener('pagehide', onHide)
    return () => {
      clearInterval(id)
      window.removeEventListener('pagehide', onHide)
    }
  }, [])

  const onRecord = (rec: StrapRecord) => {
    if (rec.kind === 'hr') {
      samples.current.push({ t: rec.t, bpm: rec.bpm, rrMs: rec.rrMs })
      while (samples.current.length && samples.current[0].t < rec.t - WINDOW_MS) {
        samples.current.shift()
      }
      setSt((s) => ({ ...s, bpm: rec.bpm, contact: rec.contact }))
    } else if (rec.kind === 'battery') {
      setSt((s) => ({ ...s, battery: rec.battery }))
    } else {
      setSt((s) => ({ ...s, link: rec.link }))
    }
  }

  const onConnect = async () => {
    setError('')
    const u = user.trim()
    const c = club.trim()
    if (!USER_RE.test(u) || !USER_RE.test(c)) {
      setError('Enter the member name and the club: letters, digits, dot, dash, underscore.')
      return
    }
    if (!client || link !== 'live') {
      setError('X2 is not connected yet.')
      return
    }
    localStorage.setItem(USER_KEY, u)
    setPhase('picking')
    let s: Strap
    try {
      s = await PickStrap()
    } catch (e) {
      setError(`No strap chosen: ${e instanceof Error ? e.message : String(e)}`)
      setPhase('idle')
      return
    }
    setDev(s.dev)
    setPhase('starting')
    samples.current = []
    setSt({ link: 'connecting', contact: null, battery: null, bpm: null })
    try {
      workout.current = await Workout.start({
        client,
        user: u,
        club: c,
        strap: s,
        onRecord,
        onPush: (stream, text) => window.dispatchEvent(new CustomEvent('x2heart:push', { detail: { stream, text } })),
      })
      strap.current = s
      setCounts(workout.current.counts)
      setPhase('on')
    } catch (e) {
      s.disconnect()
      setError(`The workout did not start: ${e instanceof Error ? e.message : String(e)}`)
      setPhase('idle')
    }
  }

  const onEnd = async () => {
    const w = workout.current
    if (!w) {
      return
    }
    setPhase('ending')
    await w.end()
    setCounts(w.counts)
    workout.current = null
    strap.current = null
    setSt((s) => ({ ...s, link: 'down' }))
    setPhase('ended')
  }

  const running = phase === 'on'
  const hr: [number, number][] = samples.current.filter((p) => p.bpm > 0).map((p) => [p.t, p.bpm])
  const rr: [number, number][] = []
  for (const p of samples.current) {
    // the beats of a notification came before it, the last one at its time
    let t = p.t
    for (let i = p.rrMs.length - 1; i >= 0; i--) {
      rr.push([t, p.rrMs[i]])
      t -= p.rrMs[i]
    }
  }
  return (
    <div
      className="sensor"
      data-phase={phase}
      data-link={running || phase === 'ending' ? st.link : phase === 'ended' ? 'down' : ''}
      data-bpm={st.bpm ?? ''}
      data-contact={st.contact === null ? '' : st.contact ? 'Y' : 'N'}
      data-battery={st.battery ?? ''}
      data-dev={dev}
      data-queued={counts?.queued ?? ''}
      data-synced={counts?.synced ?? ''}
      data-first-hr={counts?.first.hr ?? ''}
      data-first-sensor={counts?.first.sensor ?? ''}
      data-first-session={counts?.first.session ?? ''}
    >
      <div className="form">
        <label>
          Member <input value={user} onChange={(e) => setUser(e.target.value)} disabled={phase !== 'idle' && phase !== 'ended'} />
        </label>
        <label>
          Club <input value={club} onChange={(e) => setClub(e.target.value)} disabled={phase !== 'idle' && phase !== 'ended'} />
        </label>
        <span className="note">{hasToken ? 'X2 token: set' : 'X2 token: none; open the login link you got'}</span>
      </div>
      {!hasBt && <div className="warn">This browser has no Web Bluetooth. On an iPhone, open this page in the Bluefy browser; on a computer, use Chrome.</div>}
      <div className="buttons">
        {!running && phase !== 'ending' && (
          <button className="connect" onClick={() => void onConnect()} disabled={!hasBt || phase === 'picking' || phase === 'starting'}>
            Connect strap
          </button>
        )}
        {running && (
          <>
            <button className="drop" onClick={() => strap.current?.disconnect()} disabled={st.link !== 'up'}>
              Drop link
            </button>
            <button className="end" onClick={() => void onEnd()}>
              End workout
            </button>
          </>
        )}
      </div>
      {error && <div className="warn">{error}</div>}
      {phase === 'ended' && (
        <div className="note summary-link">
          The workout summary comes about 2 minutes after the end: <a href={`#/member?user=${encodeURIComponent(user.trim())}`}>Workouts</a>
        </div>
      )}
      {phase !== 'idle' && (
        <>
          <div className="now">
            <span className="bpm">
              {st.bpm && running ? st.bpm : '—'}
              <span className="unit">bpm</span>
            </span>
            <span className="state">
              {dev && <div>{dev}</div>}
              <div>{phase === 'ended' ? 'workout ended' : LINK_TEXT[st.link]}</div>
              <div>skin contact: {st.contact === null ? '—' : st.contact ? 'yes' : 'no'}</div>
              <div>battery: {st.battery === null ? '—' : `${st.battery} %`}</div>
              {counts && (
                <div>
                  records: {counts.queued} queued, {counts.synced} in X2{counts.reopens ? `, ${counts.reopens} reopens` : ''}
                </div>
              )}
              {counts?.error && <div className="warn">X2: {counts.error}</div>}
            </span>
          </div>
          <Chart title="Heart rate, bpm" pts={hr} lo={40} hi={200} dots={false} now={now} />
          <Chart title="RR intervals, ms" pts={rr} lo={250} hi={1500} dots={true} now={now} />
        </>
      )}
    </div>
  )
}
