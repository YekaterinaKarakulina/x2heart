// The floor: who is in the gym now and the last records of each, read live
// from X2 (docs/design.md, section 8).  It follows /club/<c>/floor: an "in"
// mark adds the member and opens the member's session, hr, sensor, limits,
// profile and zones streams from their last record, and alerts from its last
// ALERTS_BACK records; an "out" mark, or a session record
// that ends after the "in" mark, removes the member and closes the streams.
// The floor is written in lane mode, so a mark may be lost or repeated: a
// repeated mark changes nothing.
import { RawText, type Client } from '../../lib_x2cli/client'
import { Reader } from '../../lib_x2cli/reader'
import type { TrainerSettings } from './settings.ts'
import { NewView, type MemberView, type ZonesRec } from './tile.ts'

// The end of a range that follows the tail.
const TAIL = (1n << 64n) - 1n
// The floor marks read back at the start, to find who is in.
const FLOOR_BACK = 2000n
// The wait before the floor is read again after its read failed, as when the
// club's floor stream does not exist yet.
const RETRY_MS = 3000

// The alerts records read back when a member comes in, to find the last
// over_cap or over_max alert among the sensor alerts after it.
const ALERTS_BACK = 20n

// The member streams the floor reads.
const STREAMS = ['session', 'hr', 'sensor', 'limits', 'profile', 'zones', 'alerts'] as const
type Stream = (typeof STREAMS)[number]

export type FloorStatus = { state: 'reading' | 'live' | 'failed'; why: string }

// One stream followed from N records before its eof: each record's parsed
// JSON goes to TAKE.  A refused read (a stream the member never created) ends
// quietly, with its error to FAIL.
function Follow(client: Client, path: string, back: bigint, take: (rec: Record<string, unknown>) => void, fail: (why: string) => void): Reader {
  const reader = new Reader(client, path, (ev) => [ev.eof > back ? ev.eof - back : 0n, TAIL])
  void (async () => {
    try {
      for (let m = await reader.next(); m; m = await reader.next()) {
        const text = RawText(m.payload)
        if (text) {
          try {
            take(JSON.parse(text))
          } catch {
            // a record that is no JSON object carries nothing for the screen
          }
        }
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    }
  })()
  return reader
}

export class Floor {
  readonly members = new Map<string, MemberView>()
  status: FloorStatus = { state: 'reading', why: '' }
  private client: Client
  private s: TrainerSettings
  private readers = new Map<string, Reader[]>()
  private floor: Reader | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private change: () => void

  // Follow the floor of S.club on CLIENT; CHANGE hears each change.
  constructor(client: Client, s: TrainerSettings, change: () => void) {
    this.client = client
    this.s = s
    this.change = change
    this.Open()
  }

  stop(): void {
    this.stopped = true
    this.floor?.stop()
    if (this.retry) {
      clearTimeout(this.retry)
    }
    for (const user of [...this.readers.keys()]) {
      this.Remove(user)
    }
  }

  // Follow the floor stream; after a failed read, try again.  The marks read
  // again add no tile twice.
  private Open(): void {
    this.floor = Follow(
      this.client,
      `/club/${this.s.club}/floor`,
      FLOOR_BACK,
      (rec) => this.Mark(rec),
      (why) => {
        this.status = { state: 'failed', why }
        this.change()
        if (!this.stopped) {
          this.retry = setTimeout(() => this.Open(), RETRY_MS)
        }
      },
    )
  }

  // Take one floor mark.
  private Mark(rec: Record<string, unknown>): void {
    const user = typeof rec.user === 'string' ? rec.user : ''
    const t = typeof rec.t === 'number' ? rec.t : 0
    if (this.status.state === 'reading') {
      this.status = { state: 'live', why: '' }
    }
    if (!/^[a-z0-9_.-]+$/i.test(user)) {
      return
    }
    if (rec.event === 'in' && t >= Date.now() - this.s.staleMin * 60000) {
      const v = this.members.get(user)
      if (!v) {
        this.Add(user, t)
      } else {
        v.inT = Math.max(v.inT, t)
      }
    } else if (rec.event === 'out' && t >= (this.members.get(user)?.inT ?? Infinity)) {
      this.Remove(user)
    }
    this.change()
  }

  private Add(user: string, inT: number): void {
    if (this.stopped) {
      return
    }
    const v = NewView(user, inT)
    this.members.set(user, v)
    const dir = `${this.s.home}/${user}/heart`
    const take: Record<Stream, (rec: Record<string, unknown>) => void> = {
      session: (r) => {
        if (typeof r.end === 'number' && r.end >= v.inT) {
          this.Remove(user)
        }
      },
      hr: (r) => {
        const t = Num(r.t) ?? 0
        const now = Date.now()
        v.bpm = Num(r.bpm)
        v.hrT = t
        v.sess = typeof r.sess === 'string' ? r.sess : null
        // an old record from before the screen opened counts from its own time
        v.seenAt = t < now - this.s.silentSec * 1000 ? t : now
        if (typeof r.contact === 'boolean') {
          v.contact = r.contact
        }
      },
      sensor: (r) => {
        v.link = r.link === 'up' || r.link === 'down' ? r.link : v.link
        v.contact = typeof r.contact === 'boolean' ? r.contact : v.contact
        v.battery = Num(r.battery) ?? v.battery
      },
      limits: (r) => {
        v.hrMax = Num(r.hr_max)
        v.cap = Num(r.hr_cap)
      },
      profile: (r) => {
        v.age = Num(r.age)
        v.zonePct = Array.isArray(r.zone_pct) && r.zone_pct.length === 5 && r.zone_pct.every((z) => typeof z === 'number') ? (r.zone_pct as number[]) : null
      },
      zones: (r) => {
        v.zones = ZonesOf(r) ?? v.zones
      },
      alerts: (r) => {
        const limit = r.kind === 'over_cap' ? Num(r.cap) : r.kind === 'over_max' ? Num(r.hr_max) : null
        if ((r.kind === 'over_cap' || r.kind === 'over_max') && limit !== null) {
          v.hrAlert = { sess: typeof r.sess === 'string' ? r.sess : null, kind: r.kind, limit }
        }
      },
    }
    this.readers.set(
      user,
      STREAMS.map((s) =>
        Follow(
          this.client,
          `${dir}/${s}`,
          s === 'alerts' ? ALERTS_BACK : 1n,
          (r) => {
            if (this.members.get(user) === v) {
              take[s](r)
              this.change()
            }
          },
          () => {},
        ),
      ),
    )
  }

  private Remove(user: string): void {
    for (const r of this.readers.get(user) ?? []) {
      r.stop()
    }
    this.readers.delete(user)
    if (this.members.delete(user)) {
      this.change()
    }
  }
}

// The zones record R, or null when it is no zones record.
function ZonesOf(r: Record<string, unknown>): ZonesRec | null {
  const t = Num(r.t)
  const bpm = Num(r.bpm)
  if (t === null || bpm === null) {
    return null
  }
  return {
    sess: typeof r.sess === 'string' ? r.sess : null,
    t,
    bpm,
    pct: Num(r.pct),
    zone: Num(r.zone),
    hrMax: Num(r.hr_max),
    hrMaxSrc: r.hr_max_src === 'limits' || r.hr_max_src === 'estimate' ? r.hr_max_src : null,
    src: typeof r.src === 'string' ? r.src : '',
  }
}

function Num(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null
}
