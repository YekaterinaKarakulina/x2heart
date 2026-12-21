// One workout of the sensor page: the member's strap, held connected, feeds
// the member's hr, sensor and session streams (feed.ts), and the member's
// marks on the club's floor tell the trainer screen when the workout starts
// and ends (docs/design.md, sections 4-6).
import { Admin } from '../../lib_x2cli/admin'
import { RawRecord, type Client } from '../../lib_x2cli/client'
import { ReopenedError, openWriter, type Writer } from '../../lib_x2cli/writer'
import { FEED_STREAMS, MemberFeed, type FeedStream } from '../feed.ts'
import { realClock, type Clock } from '../strap/clock.ts'
import { ParseEvent, type StrapRecord } from '../strap/parse.ts'
import { KeepConnected, type Strap } from '../strap/strap.ts'

export type WorkoutOpts = {
  client: Client
  user: string
  club: string
  home?: string // /home: the member's streams go under <home>/<user>/heart
  strap: Strap
  clock?: Clock
  onRecord?: (rec: StrapRecord) => void // hears each record of the strap
  onPush?: (stream: FeedStream, text: string) => void // hears each record the feed queues
}

// The counts of the workout's streams: records queued, records the streams
// hold, reopens, and the error that stopped a stream.
export type WorkoutCounts = { queued: number; synced: number; reopens: number; error: string; first: Record<FeedStream, string> }

export class Workout {
  readonly dir: string
  private o: WorkoutOpts
  private feed: MemberFeed
  private floor: Writer | null = null
  private marks: Promise<void>[] = []
  private keep: (() => void) | null = null
  private off: (() => void) | null = null
  private ended = false

  private constructor(o: WorkoutOpts) {
    this.o = o
    this.dir = `${o.home ?? '/home'}/${o.user}/heart`
    this.feed = new MemberFeed(o.client, { dir: this.dir, dev: o.strap.dev, club: o.club, onPush: o.onPush })
  }

  // Create the member's streams and the floor where they are missing, open
  // them, start the session, mark the member in and connect the strap.
  static async start(o: WorkoutOpts): Promise<Workout> {
    const w = new Workout(o)
    await w.Create()
    await w.feed.open()
    w.floor = await openWriter(o.client, `/club/${o.club}/floor`, 'lane')
    const clock = o.clock ?? realClock
    w.feed.start(clock.now())
    w.Mark('in')
    w.off = o.strap.on((ev) => {
      const rec = ParseEvent(ev)
      if (rec && !w.ended) {
        w.feed.take(rec)
        o.onRecord?.(rec)
      }
    })
    w.keep = KeepConnected(o.strap, clock)
    return w
  }

  // End the session, mark the member out, drop the strap's link, and settle
  // once every stream holds every record, or after waitMs.
  async end(waitMs = 10000): Promise<void> {
    if (this.ended) {
      return
    }
    // the strap's disconnected event goes into the sensor stream first
    this.keep?.()
    this.ended = true
    this.off?.()
    this.feed.end((this.o.clock ?? realClock).now())
    this.Mark('out')
    const all = Promise.all([...Object.values(this.feed.logs).map((l) => l.flush()), ...this.marks])
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([all, new Promise((done) => (timer = setTimeout(done, waitMs)))])
    } finally {
      clearTimeout(timer)
      this.feed.close()
      this.floor?.close()
    }
  }

  get counts(): WorkoutCounts {
    const st = FEED_STREAMS.map((s) => [s, this.feed.logs[s].state] as const)
    return {
      queued: st.reduce((n, [, s]) => n + s.pushed, 0),
      synced: st.reduce((n, [, s]) => n + s.pushed - s.waiting, 0),
      reopens: st.reduce((n, [, s]) => n + s.reopens, 0),
      error: st.map(([, s]) => s.error).find(Boolean) ?? '',
      first: Object.fromEntries(FEED_STREAMS.map((s) => [s, String(this.feed.logs[s].first)])) as Record<FeedStream, string>,
    }
  }

  // Create each directory and stream of the workout; one that exists, or
  // that the member may not create, is left to the open.
  private async Create(): Promise<void> {
    const { o, dir } = this
    const admin = new Admin(o.client)
    try {
      for (const d of [dir.replace(/\/heart$/, ''), dir, '/club', `/club/${o.club}`]) {
        await admin.createDir(d).catch(() => {})
      }
      for (const s of [...FEED_STREAMS.map((s) => `${dir}/${s}`), `/club/${o.club}/floor`]) {
        await admin.createStream(s).catch(() => {})
      }
    } finally {
      admin.close()
    }
  }

  // Mark the member in or out on the floor.  A lane writer has no way to
  // confirm a record across a reopen, so a reopen sends the mark once more.
  private Mark(event: 'in' | 'out'): void {
    const rec = { t: (this.o.clock ?? realClock).now(), user: this.o.user, dev: this.o.strap.dev, event }
    const floor = this.floor
    const send = async (again: boolean): Promise<void> => {
      try {
        await floor?.publish([RawRecord(JSON.stringify(rec))])
      } catch (e) {
        if (e instanceof ReopenedError && again) {
          await send(false)
        }
      }
    }
    this.marks.push(send(true))
  }
}
