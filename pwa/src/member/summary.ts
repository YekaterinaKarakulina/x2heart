// The member's workouts: the records of /home/<u>/heart/summary, which the
// userproc summary writes about 2 minutes after a workout ends
// (docs/design.md, sections 5 and 7), read from the last BACK records on,
// then live.  A stream that is missing, as with a member who never finished a
// workout, is read again every RETRY_MS.
import { RawText, type Client } from '../../lib_x2cli/client'
import { Reader } from '../../lib_x2cli/reader'

// The end of a range that follows the tail.
const TAIL = (1n << 64n) - 1n
// The records read back at the start.
export const BACK = 50n
// The wait before a failed read starts again.
const RETRY_MS = 3000

// One workout of the summary stream.  A null value is one summary could not
// compute: zoneS and trimp with no max heart rate and no age, kcal with no
// weight or age, drop60s with no recovery measured.
export type WorkoutSum = {
  sess: string
  beg: number
  end: number
  zoneS: number[] | null
  bpmAvg: number | null
  bpmMax: number | null
  kcal: number | null
  trimp: number | null
  drop60s: number | null
  ended: 'session' | 'timeout'
  src: string
}

// The workout of summary record R, or null when R is none.
export function WorkoutOf(r: Record<string, unknown>): WorkoutSum | null {
  const beg = Num(r.beg)
  const end = Num(r.end)
  if (typeof r.sess !== 'string' || beg === null || end === null) {
    return null
  }
  const z = r.zone_s
  return {
    sess: r.sess,
    beg,
    end,
    zoneS: Array.isArray(z) && z.length === 5 && z.every((x) => Num(x) !== null) ? (z as number[]) : null,
    bpmAvg: Num(r.bpm_avg),
    bpmMax: Num(r.bpm_max),
    kcal: Num(r.kcal),
    trimp: Num(r.trimp),
    drop60s: Num(r.drop_60s),
    ended: r.ended === 'timeout' ? 'timeout' : 'session',
    src: typeof r.src === 'string' ? r.src : '',
  }
}

// The text of a value summary could not compute.
export const NULL_TEXT = {
  zones: 'no max heart rate set',
  kcal: 'no weight or age in the profile',
  drop: 'no recovery measured',
}

// The whole minutes of a span of MS milliseconds, rounded.
export function Minutes(ms: number): number {
  return Math.round(ms / 60000)
}

// A duration of MS milliseconds as "47 min" or "1 h 05 min".
export function DurationText(ms: number): string {
  const m = Minutes(ms)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`
}

export type SummaryStatus = { state: 'reading' | 'live' | 'failed'; why: string }

// The workouts of USER's summary stream on CLIENT, newest first by start;
// CHANGE hears each change.  A record with the sess of a workout already
// held replaces it.
export class MemberSummary {
  workouts: WorkoutSum[] = []
  status: SummaryStatus = { state: 'reading', why: '' }
  private client: Client
  private path: string
  private reader: Reader | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private change: () => void

  constructor(client: Client, home: string, user: string, change: () => void) {
    this.client = client
    this.path = `${home}/${user}/heart/summary`
    this.change = change
    this.Open()
  }

  stop(): void {
    this.stopped = true
    this.reader?.stop()
    if (this.retry) {
      clearTimeout(this.retry)
    }
  }

  private Open(): void {
    const reader = new Reader(this.client, this.path, (ev) => {
      if (this.status.state !== 'live') {
        this.status = { state: 'live', why: '' }
        this.change()
      }
      return [ev.eof > BACK ? ev.eof - BACK : 0n, TAIL]
    })
    this.reader = reader
    void (async () => {
      try {
        for (let m = await reader.next(); m; m = await reader.next()) {
          this.Take(RawText(m.payload))
        }
      } catch (e) {
        if (this.stopped) {
          return
        }
        this.status = { state: 'failed', why: e instanceof Error ? e.message : String(e) }
        this.change()
        this.retry = setTimeout(() => this.Open(), RETRY_MS)
      }
    })()
  }

  private Take(text: string | null): void {
    let w: WorkoutSum | null = null
    try {
      w = text ? WorkoutOf(JSON.parse(text)) : null
    } catch {
      // a record that is no JSON object is no workout
    }
    if (!w || this.stopped) {
      return
    }
    const rest = this.workouts.filter((x) => x.sess !== w.sess)
    this.workouts = [...rest, w].sort((a, b) => b.beg - a.beg)
    this.change()
  }
}

function Num(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null
}
