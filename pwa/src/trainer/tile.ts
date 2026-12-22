// What a tile of the trainer screen shows of one member, from the last
// records of the member's streams: the percent of the max heart rate, the
// zone, the alert and the sensor state.  The zones userproc writes the zone
// and the alerts (docs/design.md, section 7); while a member's session has no
// zones record within ZONES_LAG_MS of its last heart-rate record, as on the
// fake gateway, which runs no userproc, the screen computes them here by the
// same rules.  The modules import with .ts
// extensions so the check runs them under node.
import type { TrainerSettings } from './settings.ts'

// The last records the screen read of one member.
export type MemberView = {
  user: string
  inT: number // the time of the floor "in" mark
  bpm: number | null // the last heart rate; 0 while the strap has no skin contact
  hrT: number // the time of the last heart-rate record
  seenAt: number // when the screen took the last heart-rate record, in its own clock
  link: 'up' | 'down' | null
  contact: boolean | null
  battery: number | null
  hrMax: number | null // from limits
  cap: number | null // the limit a doctor or a test set: "cap 140"
  age: number | null // from profile, for the estimate of the max heart rate
  zonePct: number[] | null // the member's own zone bounds, from profile
  sess: string | null // the session of the last heart-rate record
  zones: ZonesRec | null // the last zones record
  hrAlert: AlertRec | null // the last over_cap or over_max alerts record
}

// The fields of a zones record the tile shows.
export type ZonesRec = {
  sess: string | null
  t: number
  bpm: number
  pct: number | null
  zone: number | null
  hrMax: number | null
  hrMaxSrc: 'limits' | 'estimate' | null
  src: string
}

// An over_cap or over_max alerts record: the limit the heart rate passed.
export type AlertRec = { sess: string | null; kind: 'over_cap' | 'over_max'; limit: number }

export function NewView(user: string, inT: number): MemberView {
  return { user, inT, bpm: null, hrT: 0, seenAt: 0, link: null, contact: null, battery: null, hrMax: null, cap: null, age: null, zonePct: null, sess: null, zones: null, hrAlert: null }
}

// The sensor state a tile shows: no heart-rate record for silentSec, the
// strap's link down, no skin contact, or live.
export type SensorState = 'silent' | 'link-down' | 'no-contact' | 'live'

export type Tile = {
  user: string
  bpm: number | null
  hrMax: number | null
  hrMaxSrc: 'limits' | 'estimate' | null
  pct: number | null
  zone: number | null // 0 below zone 1, else 1-5
  cap: number | null
  alert: 'over_cap' | 'over_max' | null
  state: SensorState
  silentSec: number // seconds since the last heart-rate record
  batteryLow: boolean
  battery: number | null
  src: string // the src of the zones record the tile shows, or "page" when the page computed it
}

// The zone of PCT percent of the max heart rate, given the lower bounds of
// zones 1-5: 0 below the first bound.
export function ZoneOf(pct: number, bounds: number[]): number {
  return bounds.filter((b) => pct >= b).length
}

// The percent of HRMAX that BPM is, rounded.
export function PctOf(bpm: number, hrMax: number): number {
  return Math.round((bpm / hrMax) * 100)
}

// The most a zones record may trail the last heart-rate record before the
// page computes the tile itself: zones writes one record a second, and a
// stopped or lagging zones would otherwise freeze the tile.
export const ZONES_LAG_MS = 5000

// The tile of member V at NOW, under settings S.
export function TileOf(v: MemberView, now: number, s: TrainerSettings): Tile {
  const z = v.zones
  const h = z && z.sess === v.sess && v.hrT - z.t <= ZONES_LAG_MS ? FromZones(v, z) : FromPage(v, s)
  return { ...h, ...SensorOf(v, now, s), user: v.user }
}

type HrPart = Pick<Tile, 'bpm' | 'hrMax' | 'hrMaxSrc' | 'pct' | 'zone' | 'cap' | 'alert' | 'src'>

// The heart-rate part of the tile from zones record Z of the session the
// member's strap sends: the alert of that session holds while the heart rate
// stays above the limit it passed.
function FromZones(v: MemberView, z: ZonesRec): HrPart {
  const a = v.hrAlert && v.hrAlert.sess === z.sess && z.bpm > v.hrAlert.limit ? v.hrAlert : null
  return {
    bpm: z.bpm,
    hrMax: z.hrMax,
    hrMaxSrc: z.hrMaxSrc,
    pct: z.pct,
    zone: z.zone,
    cap: a?.kind === 'over_cap' ? a.limit : v.cap,
    alert: a?.kind ?? null,
    src: z.src,
  }
}

// The heart-rate part of the tile computed on the page from the last hr,
// limits and profile records.
function FromPage(v: MemberView, s: TrainerSettings): HrPart {
  const est = v.hrMax === null && v.age !== null ? 220 - v.age : null
  const hrMax = v.hrMax ?? est
  const live = v.bpm !== null && v.bpm > 0
  const pct = live && hrMax ? PctOf(v.bpm!, hrMax) : null
  const zone = pct === null ? null : ZoneOf(pct, v.zonePct ?? s.zonePct)
  let alert: Tile['alert'] = null
  if (live && v.cap !== null && v.bpm! > v.cap) {
    alert = 'over_cap'
  } else if (live && hrMax !== null && v.bpm! > hrMax) {
    alert = 'over_max'
  }
  return {
    bpm: v.bpm,
    hrMax,
    hrMaxSrc: v.hrMax !== null ? 'limits' : est !== null ? 'estimate' : null,
    pct,
    zone,
    cap: v.cap,
    alert,
    src: 'page',
  }
}

// The sensor part of the tile at NOW.
function SensorOf(v: MemberView, now: number, s: TrainerSettings): Pick<Tile, 'state' | 'silentSec' | 'batteryLow' | 'battery'> {
  const silent = v.seenAt === 0 ? Infinity : (now - v.seenAt) / 1000
  let state: SensorState = 'live'
  if (silent >= s.silentSec) {
    state = 'silent'
  } else if (v.link === 'down') {
    state = 'link-down'
  } else if (v.contact === false || v.bpm === 0) {
    state = 'no-contact'
  }
  return {
    state,
    silentSec: Number.isFinite(silent) ? Math.floor(silent) : -1,
    batteryLow: v.battery !== null && v.battery <= s.batteryLow,
    battery: v.battery,
  }
}
