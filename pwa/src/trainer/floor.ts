// The floor: who is in the gym now and the last records of each, read live
// from X2 (docs/design.md, section 10).  It follows /club/<c>/floor: an "in"
// mark adds the member, follows the member's hr, sensor and zones from their
// last record and alerts from its last ALERTS_BACK records, and reads the last
// record of session, limits and profile at once and every REFRESH_MS; an
// "out" mark, or a session record that ends after the "in" mark, removes the
// member and stops the reads.  The floor is written in lane mode, so a mark
// may be lost or repeated: a repeated mark changes nothing.
//
// The gateway refuses a session more fetches at once than a bound (256 for an
// anonymous login, x2gw.FSession.zd_fetch), so the floor follows four streams
// a member and runs at most MAX_READS reads at once, queueing the rest; a
// follow that fails or ends starts again after a pause, so a refused read
// costs a tile no more than that pause.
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
// The longest wait before a member's follow starts again: the pause doubles
// from RETRY_MS with each read that ends with no record.
const RETRY_MAX_MS = 30000

// The alerts records read back when a member comes in, to find the last
// over_cap or over_max alert among the sensor alerts after it.
const ALERTS_BACK = 20n

// The reads of the members the floor runs at once, under the gateway's bound
// of 256 fetches a session; the floor's own read and the fetches the gateway
// has yet to free after a stop take the rest.
export const MAX_READS = 240
// How often the last record of a member's session, limits and profile is read
// again.
export const REFRESH_MS = 30000

// The member streams the floor follows, and those it reads the last record of.
const FOLLOWED = ['hr', 'sensor', 'zones', 'alerts'] as const
const POLLED = ['session', 'limits', 'profile'] as const
type Stream = (typeof FOLLOWED)[number] | (typeof POLLED)[number]

export type FloorStatus = { state: 'reading' | 'live' | 'failed'; why: string }

// One stream read from BACK records before its eof, to the eof, or with
// FOLLOW on along the tail: each record's parsed JSON goes to TAKE, and DONE
// hears the end with the records taken and why it failed, else null.  A
// refused read (a stream the member never created) ends with its error.
function Read(client: Client, path: string, back: bigint, follow: boolean, take: (rec: Record<string, unknown>) => void, done: (n: number, why: string | null) => void): Reader {
  const reader = new Reader(client, path, (ev) => [ev.eof > back ? ev.eof - back : 0n, follow ? TAIL : ev.eof])
  void (async () => {
    let n = 0
    let why: string | null = null
    try {
      for (let m = await reader.next(); m; m = await reader.next()) {
        n++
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
      why = e instanceof Error ? e.message : String(e)
    }
    done(n, why)
  })()
  return reader
}

// The reads that may run at once: a read takes a slot, or waits in line for
// one, and gives it back at its end.
class Slots {
  private used = 0
  private line: (() => void)[] = []
  private cap: number

  constructor(cap: number) {
    this.cap = cap
  }

  // Run RUN once a slot is free; RUN owns the slot until it calls give().
  take(run: () => void): void {
    if (this.used < this.cap) {
      this.used++
      run()
    } else {
      this.line.push(run)
    }
  }

  give(): void {
    const next = this.line.shift()
    if (next) {
      next()
    } else {
      this.used--
    }
  }
}

// What the floor holds for one member: the stops of its running reads, and
// its timers.
type Held = { stops: Set<() => void>; timers: Set<ReturnType<typeof setTimeout>> }

export class Floor {
  readonly members = new Map<string, MemberView>()
  status: FloorStatus = { state: 'reading', why: '' }
  private client: Client
  private s: TrainerSettings
  private held = new Map<string, Held>()
  private slots = new Slots(MAX_READS)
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
    for (const user of [...this.held.keys()]) {
      this.Remove(user)
    }
  }

  // Follow the floor stream; after a failed read, try again.  The marks read
  // again add no tile twice.
  private Open(): void {
    this.floor = Read(
      this.client,
      `/club/${this.s.club}/floor`,
      FLOOR_BACK,
      true,
      (rec) => this.Mark(rec),
      (_n, why) => {
        if (this.stopped) {
          return
        }
        this.status = { state: 'failed', why: why ?? 'the read ended' }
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
    const held: Held = { stops: new Set(), timers: new Set() }
    this.held.set(user, held)
    const here = () => this.members.get(user) === v
    const apply = (st: Stream) => (r: Record<string, unknown>) => {
      if (here()) {
        take[st](r)
        this.change()
      }
    }
    // after a pause, unless the member left
    const later = (ms: number, run: () => void) => {
      const id = setTimeout(() => {
        held.timers.delete(id)
        if (here()) {
          run()
        }
      }, ms)
      held.timers.add(id)
    }
    const follow = (st: (typeof FOLLOWED)[number], fails: number) => {
      this.Slot(held, `${dir}/${st}`, st === 'alerts' ? ALERTS_BACK : 1n, true, apply(st), (n) => {
        const k = n > 0 ? 0 : fails + 1
        later(Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, k - 1)), () => follow(st, k))
      })
    }
    const poll = () => {
      for (const st of POLLED) {
        this.Slot(held, `${dir}/${st}`, 1n, false, apply(st), () => {})
      }
      later(REFRESH_MS, poll)
    }
    for (const st of FOLLOWED) {
      follow(st, 0)
    }
    poll()
  }

  // Read PATH for the member HELD names, in a slot: from BACK records before
  // the eof, along the tail with FOLLOW; TAKE hears each record, and DONE the
  // records taken at an end the floor did not ask for.
  private Slot(held: Held, path: string, back: bigint, follow: boolean, take: (rec: Record<string, unknown>) => void, done: (n: number) => void): void {
    let reader: Reader | null = null
    let mine = false
    let stopped = false
    const give = () => {
      if (mine) {
        mine = false
        this.slots.give()
      }
    }
    const stop = () => {
      stopped = true
      reader?.stop()
      give()
    }
    held.stops.add(stop)
    this.slots.take(() => {
      mine = true
      if (stopped) {
        give()
        return
      }
      reader = Read(this.client, path, back, follow, take, (n) => {
        held.stops.delete(stop)
        give()
        if (!stopped) {
          done(n)
        }
      })
    })
  }

  private Remove(user: string): void {
    const held = this.held.get(user)
    this.held.delete(user)
    for (const stop of held?.stops ?? []) {
      stop()
    }
    for (const id of held?.timers ?? []) {
      clearTimeout(id)
    }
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
