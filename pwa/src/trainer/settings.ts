// The settings of the trainer screen, each with a safe default.  A setting
// the browser keeps in localStorage under "x2heart.trainer" (JSON) replaces
// the default, and ?club=<c> in the location hash (#/trainer?club=sever)
// replaces the club.
//
// A member's own zone bounds (profile.zone_pct, docs/design.md, section 5)
// replace zonePct for that member.

export type TrainerSettings = {
  club: string // the club whose floor the screen shows: /club/<club>/floor
  home: string // the members' home directories go under it: <home>/<u>/heart
  zonePct: number[] // the lower bounds of zones 1-5, in percent of the max heart rate
  batteryLow: number // a battery at or below this percent shows low
  silentSec: number // a member with no heart-rate record for this long shows silent
  staleMin: number // a floor "in" mark older than this many minutes adds no tile
}

export const TRAINER_DEFAULTS: TrainerSettings = {
  club: 'sim',
  home: '/home',
  zonePct: [50, 60, 70, 80, 90],
  batteryLow: 15,
  silentSec: 10,
  staleMin: 240,
}

export const SETTINGS_KEY = 'x2heart.trainer'

// The settings: the defaults, then what localStorage holds, then the hash's
// club.
export function LoadSettings(): TrainerSettings {
  let kept: Partial<TrainerSettings> = {}
  try {
    kept = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<TrainerSettings>
  } catch {
    kept = {}
  }
  const ret = { ...TRAINER_DEFAULTS, ...kept }
  if (!ValidZones(ret.zonePct)) {
    ret.zonePct = TRAINER_DEFAULTS.zonePct
  }
  const club = new URLSearchParams(location.hash.split('?')[1] ?? '').get('club')
  if (club) {
    ret.club = club
  }
  return ret
}

// True when ZONES holds five increasing percents.
export function ValidZones(zones: unknown): zones is number[] {
  return Array.isArray(zones) && zones.length === 5 && zones.every((z, i) => typeof z === 'number' && (i === 0 || z > zones[i - 1]))
}
