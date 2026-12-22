// The trainer screen: a live tile per member on the floor (docs/design.md,
// section 10): name, heart rate, percent of the max heart rate, the zone as
// a color, the limit and an alert above it, and the sensor state.  The limits
// come from a doctor or a test; the screen only shows where a member stands
// against them.  The zone and the alerts come from the zones userproc, and
// data-src names their source: its src, or "page" when the page computed
// them.  Each tile carries its values in data- attributes for
// pnpm check:trainer.
import { useEffect, useState } from 'react'
import { Floor } from '../trainer/floor.ts'
import { LoadSettings } from '../trainer/settings.ts'
import { TileOf, type Tile } from '../trainer/tile.ts'
import type { PageProps } from '../x2'

// How often the screen draws again: the silence of a member grows with no
// record arriving.
const DRAW_MS = 500

const STATE_TEXT: Record<Tile['state'], string> = {
  live: 'strap connected',
  'link-down': 'strap out of range',
  'no-contact': 'no skin contact',
  silent: 'no data',
}

function TileView({ t }: { t: Tile }) {
  const cls = ['tile', `zone${t.zone ?? 'x'}`, t.alert ? 'alert' : '', t.state !== 'live' ? 'off' : ''].filter(Boolean).join(' ')
  return (
    <div
      className={cls}
      data-user={t.user}
      data-bpm={t.bpm ?? ''}
      data-pct={t.pct ?? ''}
      data-zone={t.zone ?? ''}
      data-alert={t.alert ?? ''}
      data-state={t.state}
      data-src={t.src}
      data-battery-low={t.batteryLow ? 'Y' : 'N'}
    >
      <div className="name">{t.user}</div>
      <div className="bpm">
        {t.bpm && t.state !== 'silent' ? t.bpm : '—'}
        <span className="unit">bpm</span>
      </div>
      <div className="pct">
        {t.pct !== null && t.state !== 'silent' ? `${t.pct}% of max` : ''}
        {t.zone !== null && t.state !== 'silent' ? ` · zone ${t.zone}` : ''}
      </div>
      <div className="limit">
        {t.hrMaxSrc === 'estimate' ? `max ≈${t.hrMax} (estimate)` : t.hrMax !== null ? `max ${t.hrMax}` : 'no max set'}
        {t.cap !== null ? ` · cap ${t.cap}` : ''}
      </div>
      {t.alert === 'over_cap' && <div className="warn">above cap {t.cap}</div>}
      {t.alert === 'over_max' && <div className="warn">above max {t.hrMax}</div>}
      <div className="sensor">
        {STATE_TEXT[t.state]}
        {t.state === 'silent' && t.silentSec >= 0 ? ` ${t.silentSec} s` : ''}
        {t.batteryLow ? ` · low battery ${t.battery}%` : ''}
      </div>
    </div>
  )
}

export function TrainerPage({ client }: PageProps) {
  const [settings] = useState(LoadSettings)
  const [floor, setFloor] = useState<Floor | null>(null)
  const [, setDraw] = useState(0)
  useEffect(() => {
    if (!client) {
      return
    }
    const f = new Floor(client, settings, () => {})
    setFloor(f)
    const timer = setInterval(() => setDraw((n) => n + 1), DRAW_MS)
    return () => {
      clearInterval(timer)
      f.stop()
    }
  }, [client, settings])
  const now = Date.now()
  const tiles = floor ? [...floor.members.values()].map((v) => TileOf(v, now, settings)).sort((a, b) => a.user.localeCompare(b.user)) : []
  const alerts = tiles.filter((t) => t.alert).length
  return (
    <>
      <h1 className="floor-head">
        Gym {settings.club}: {tiles.length} on the floor
        {alerts > 0 && <span className="warn"> · alerts: {alerts}</span>}
        {floor?.status.state === 'failed' && <span className="warn"> · cannot read the floor stream: {floor.status.why}</span>}
      </h1>
      <div className="tiles">
        {tiles.map((t) => (
          <TileView key={t.user} t={t} />
        ))}
      </div>
    </>
  )
}
