// What a tile of the trainer screen shows of one member, from the last
// records of the member's streams: the percent of the max heart rate, the
// zone, the alert and the sensor state.  Until the zones userproc writes
// zones and alerts (docs/design.md, section 7), the screen computes them here
// by the same rules.  The modules import with .ts extensions so the check
// runs them under node.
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
  cap: number | null // the limit a doctor or a test set: "не выше 140"
  age: number | null // from profile, for the estimate of the max heart rate
  zonePct: number[] | null // the member's own zone bounds, from profile
}

export function NewView(user: string, inT: number): MemberView {
  return { user, inT, bpm: null, hrT: 0, seenAt: 0, link: null, contact: null, battery: null, hrMax: null, cap: null, age: null, zonePct: null }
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

// The tile of member V at NOW, under settings S.
export function TileOf(v: MemberView, now: number, s: TrainerSettings): Tile {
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
    user: v.user,
    bpm: v.bpm,
    hrMax,
    hrMaxSrc: v.hrMax !== null ? 'limits' : est !== null ? 'estimate' : null,
    pct,
    zone,
    cap: v.cap,
    alert,
    state,
    silentSec: Number.isFinite(silent) ? Math.floor(silent) : -1,
    batteryLow: v.battery !== null && v.battery <= s.batteryLow,
    battery: v.battery,
  }
}
