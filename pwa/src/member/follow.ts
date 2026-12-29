// A stream of a member's home read from its last BACK records on, then live,
// for the member page's views.  A read that fails, as of a stream that is
// missing, starts again from the last BACK records after RETRY_MS, so a
// taker keys its records and keeps the last of each key.
import { RawText, type Client } from '../../lib_x2cli/client'
import { Reader } from '../../lib_x2cli/reader'

// The end of a range that follows the tail.
const TAIL = (1n << 64n) - 1n
// The wait before a failed read starts again.
const RETRY_MS = 3000

export type FollowStatus = { state: 'reading' | 'live' | 'failed'; why: string }

// The JSON objects of stream PATH on CLIENT from the last BACK records on,
// each handed to TAKE; CHANGE hears each change of the status.
export class Follow {
  status: FollowStatus = { state: 'reading', why: '' }
  private client: Client
  private path: string
  private back: bigint
  private reader: Reader | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private take: (r: Record<string, unknown>) => void
  private change: () => void

  constructor(client: Client, path: string, back: bigint, take: (r: Record<string, unknown>) => void, change: () => void) {
    this.client = client
    this.path = path
    this.back = back
    this.take = take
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
      return [ev.eof > this.back ? ev.eof - this.back : 0n, TAIL]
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
    let r: unknown = null
    try {
      r = text ? JSON.parse(text) : null
    } catch {
      // a record that is no JSON is no record of the member
    }
    if (r && typeof r === 'object' && !Array.isArray(r) && !this.stopped) {
      this.take(r as Record<string, unknown>)
    }
  }
}
