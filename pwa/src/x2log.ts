// The append log: one X2 stream written in append mode from an outbox, so that
// every record reaches the stream once, in order, across lost connections
// (docs/design.md, section 6).
//
// The outbox holds each record from push() until a sync or a reopen shows the
// stream holds it.  The record at index i of the outbox goes at seqno base + i.
// The Writer publishes from the outbox's first unsent record.  After a lost
// connection the x2cli library opens the stream again, and the next publish or
// sync rejects with ReopenedError at the stream's eof: an append writer's eof
// is its own, so the records below it are in the stream and leave the outbox,
// and the rest go out again from the eof.  X2 drops a record whose seqno is
// taken, so a record sent twice lands once.
//
// Every syncMs the log asks where the stream ends, so the outbox holds only
// the records of the last seconds.  The outbox lives in memory, so a reload
// of the sensor page loses the records not yet in the stream.  TODO: keep it
// in IndexedDB (docs/design.md, section 6).
import { RawRecord, type Client } from '../lib_x2cli/client'
import { ReopenedError, openWriter, type Writer } from '../lib_x2cli/writer'

// The state of an append log, for a check or a screen: the seqno of the
// outbox's first record, the records waiting in it and the ones of them sent,
// whether a sync is out, the records pushed since the log began, the reopens
// it went through, and the error that stopped it.
export type LogState = { base: bigint; waiting: number; sent: number; syncing: boolean; pushed: number; reopens: number; error: string }

export class AppendLog {
  readonly path: string
  private client: Client
  private writer: Writer | null = null
  private outbox: Uint8Array[] = []
  private base = -1n // the seqno of outbox[0]; -1 until the open answers
  private sent = 0 // the outbox records the Writer published since the last reopen
  private pushed = 0
  private reopens = 0
  private error = ''
  private running = false
  private closed = false
  private wakes: (() => void)[] = []
  private syncMs: number
  private syncTimer: ReturnType<typeof setInterval> | null = null
  private syncing = false
  // the eof the stream had when the log opened it
  first = -1n

  constructor(client: Client, path: string, syncMs = 5000) {
    this.client = client
    this.path = path
    this.syncMs = syncMs
  }

  // Open the stream in append mode and start the publish loop.  Rejects when
  // the open fails.
  async open(): Promise<void> {
    this.writer = await openWriter(this.client, this.path, 'append')
    this.base = this.writer.next
    this.first = this.base
    void this.Run()
    this.syncTimer = setInterval(() => {
      if (this.sent > 0 && !this.syncing && !this.error) {
        void this.Sync()
      }
    }, this.syncMs)
  }

  // Queue the text of one record; the publish loop sends it.
  push(text: string): void {
    this.outbox.push(RawRecord(text))
    this.pushed++
    this.Wake()
  }

  get state(): LogState {
    return { base: this.base, waiting: this.outbox.length, sent: this.sent, syncing: this.syncing, pushed: this.pushed, reopens: this.reopens, error: this.error }
  }

  // Settle once the stream holds every record pushed so far: sync until the
  // stream's eof passes the outbox.  Rejects when the log failed.
  async flush(): Promise<void> {
    for (;;) {
      if (this.error) {
        throw new Error(`${this.path}: ${this.error}`)
      }
      if (this.outbox.length === 0) {
        return
      }
      if (this.writer && this.base >= 0n && this.sent === this.outbox.length && !this.syncing) {
        await this.Sync()
      } else {
        await new Promise<void>((done) => {
          this.wakes.push(done)
          setTimeout(done, 200)
        })
      }
    }
  }

  // Stop the publish loop and end the writer; the records still in the
  // outbox stay unsent.
  close(): void {
    this.closed = true
    if (this.syncTimer) {
      clearInterval(this.syncTimer)
    }
    this.Wake()
    this.writer?.close()
  }

  private Wake(): void {
    for (const w of this.wakes.splice(0)) {
      w()
    }
  }

  // Ask where the stream ends, and drop from the outbox the records below.
  private async Sync(): Promise<void> {
    this.syncing = true
    try {
      this.Trim(await this.writer!.sync())
    } catch (e) {
      this.Fail(e)
    }
    this.syncing = false
  }

  // Drop the records below EOF from the outbox; an eof below the outbox's
  // first record is an answer older than the last trim.
  private Trim(eof: bigint): void {
    const n = eof - this.base
    if (n < 0n) {
      return
    }
    if (n > BigInt(this.outbox.length)) {
      this.error = `eof ${eof} lies outside the outbox at ${this.base}+${this.outbox.length}: another writer wrote the stream`
      return
    }
    this.outbox.splice(0, Number(n))
    this.sent = Math.max(0, this.sent - Number(n))
    this.base = eof
  }

  // Take an error of a publish or a sync: a reopen trims and sends again from
  // its eof, anything else stops the log.
  private Fail(e: unknown): void {
    if (e instanceof ReopenedError) {
      this.reopens++
      this.sent = 0
      this.Trim(e.eof)
    } else {
      this.error = e instanceof Error ? e.message : String(e)
    }
    // a sync may take the reopen while the publish loop sleeps: wake it to
    // send the outbox again
    this.Wake()
  }

  // Publish each record of the outbox once, from its first unsent one, while
  // the log runs.
  private async Run(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    while (!this.closed && !this.error) {
      if (this.sent < this.outbox.length) {
        const recs = this.outbox.slice(this.sent)
        // the Writer's next seqno is base + sent; after a reopen it is the
        // eof, and the publish rejects with ReopenedError, which Fail trims to
        try {
          await this.writer!.publish(recs)
          this.sent += recs.length
        } catch (e) {
          this.Fail(e)
        }
      } else {
        await new Promise<void>((done) => this.wakes.push(done))
      }
    }
    this.running = false
    this.Wake()
  }
}
