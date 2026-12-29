// The member feed: turns the records of one member's strap (strap/parse.ts)
// into the records of the member's hr, sensor and session streams
// (docs/design.md, sections 4 and 5) and writes each stream through an append
// log (x2log.ts).  The sensor page and the gym simulator share it.
//
// - hr gets one record per Heart Rate Measurement;
// - sensor gets one record per change of the link, the skin contact or the
//   battery, carrying all three;
// - session gets a record at the start of the workout, with end null, and one
//   at its end.
import type { Client } from '../lib_x2cli/client'
import type { StrapRecord } from './strap/parse.ts'
import { AppendLog } from './x2log.ts'

// The streams a feed writes, under the member's heart directory.
export const FEED_STREAMS = ['hr', 'sensor', 'session'] as const
export type FeedStream = (typeof FEED_STREAMS)[number]

export type FeedOpts = {
  dir: string // the member's heart directory: /home/<u>/heart
  dev: string // the strap: polar-h10:A1B2C3
  club: string // the club the workout runs in
  // hears the text of each record the feed queues, for a check
  onPush?: (stream: FeedStream, text: string) => void
}

// The id of a session that starts at T on the strap DEV: its UTC minute and
// the strap's address.
export function SessOf(t: number, dev: string): string {
  return `${new Date(t).toISOString().slice(0, 16)}Z-${dev.replace(/^.*:/, '')}`
}

// The state of the strap the sensor stream carries.
type SensorState = { link: 'up' | 'down'; contact: boolean | null; battery: number | null }

export class MemberFeed {
  readonly logs: Record<FeedStream, AppendLog>
  private o: FeedOpts
  private sess = ''
  private beg = 0
  private state: SensorState = { link: 'down', contact: null, battery: null }

  constructor(client: Client, opts: FeedOpts) {
    this.o = opts
    this.logs = {
      hr: new AppendLog(client, `${opts.dir}/hr`),
      sensor: new AppendLog(client, `${opts.dir}/sensor`),
      session: new AppendLog(client, `${opts.dir}/session`),
    }
  }

  // Open the three streams, which must exist.
  async open(): Promise<void> {
    await Promise.all(Object.values(this.logs).map((l) => l.open()))
  }

  // The id of the session the feed writes, empty before start().
  get session(): string {
    return this.sess
  }

  // Start a workout at T, in ms since the epoch, under SESS, by default the
  // minute of T and the strap.
  start(t: number, sess = SessOf(t, this.o.dev)): void {
    this.beg = t
    this.sess = sess
    this.Push('session', { sess: this.sess, kind: 'workout', club: this.o.club, dev: this.o.dev, beg: t, end: null })
  }

  // Go on with the workout SESS that began at BEG and whose session holds no
  // end: the records that follow carry SESS, and the session gets no start.
  resume(sess: string, beg: number): void {
    this.beg = beg
    this.sess = sess
  }

  // End the workout at T.
  end(t: number): void {
    this.Push('session', { sess: this.sess, kind: 'workout', club: this.o.club, dev: this.o.dev, beg: this.beg, end: t })
  }

  // Take one record of the strap.
  take(rec: StrapRecord): void {
    if (rec.kind === 'hr') {
      this.Push('hr', { sess: this.sess, t: rec.t, bpm: rec.bpm, rr_ms: rec.rrMs, contact: rec.contact })
      this.Sensor(rec.t, { contact: rec.contact })
    } else if (rec.kind === 'battery') {
      this.Sensor(rec.t, { battery: rec.battery })
    } else {
      this.Sensor(rec.t, { link: rec.link })
    }
  }

  // Close the streams' writers.
  close(): void {
    for (const l of Object.values(this.logs)) {
      l.close()
    }
  }

  // Write a sensor record at T when CHANGE moves the state.
  private Sensor(t: number, change: Partial<SensorState>): void {
    const next = { ...this.state, ...change }
    if (next.link !== this.state.link || next.contact !== this.state.contact || next.battery !== this.state.battery) {
      this.state = next
      this.Push('sensor', { sess: this.sess, t, dev: this.o.dev, ...next })
    }
  }

  private Push(stream: FeedStream, rec: object): void {
    const text = JSON.stringify(rec)
    this.o.onPush?.(stream, text)
    this.logs[stream].push(text)
  }
}
