// The trainer screen: a live tile per member on the floor (docs/design.md,
// section 10): name, heart rate, percent of the max heart rate, the zone as
// a color, the limit and an alert above it, and the sensor state.  The limits
// come from a doctor or a test; the screen only shows where a member stands
// against them.  Each tile carries its values in data- attributes for
// pnpm check:trainer.
import { useEffect, useState } from 'react'
import type { Client } from '../../lib_x2cli/client'
import { Floor } from '../trainer/floor.ts'
import { LoadSettings } from '../trainer/settings.ts'
import { TileOf, type Tile } from '../trainer/tile.ts'

// How often the screen draws again: the silence of a member grows with no
// record arriving.
const DRAW_MS = 500

const STATE_TEXT: Record<Tile['state'], string> = {
  live: 'датчик на связи',
  'link-down': 'датчик не на связи',
  'no-contact': 'нет контакта с кожей',
  silent: 'нет данных',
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
      data-battery-low={t.batteryLow ? 'Y' : 'N'}
    >
      <div className="name">{t.user}</div>
      <div className="bpm">
        {t.bpm && t.state !== 'silent' ? t.bpm : '—'}
        <span className="unit">уд/мин</span>
      </div>
      <div className="pct">
        {t.pct !== null && t.state !== 'silent' ? `${t.pct}% макс.` : ''}
        {t.zone !== null && t.state !== 'silent' ? ` · зона ${t.zone}` : ''}
      </div>
      <div className="limit">
        {t.hrMaxSrc === 'estimate' ? `макс. ≈${t.hrMax} (оценка)` : t.hrMax !== null ? `макс. ${t.hrMax}` : 'максимум не задан'}
        {t.cap !== null ? ` · предел ${t.cap}` : ''}
      </div>
      {t.alert === 'over_cap' && <div className="warn">выше предела {t.cap}</div>}
      {t.alert === 'over_max' && <div className="warn">выше максимума {t.hrMax}</div>}
      <div className="sensor">
        {STATE_TEXT[t.state]}
        {t.state === 'silent' && t.silentSec >= 0 ? ` ${t.silentSec} с` : ''}
        {t.batteryLow ? ` · заряд ${t.battery}%` : ''}
      </div>
    </div>
  )
}

export function TrainerPage({ client }: { client: Client | null }) {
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
        Зал {settings.club}: {tiles.length} на полу
        {alerts > 0 && <span className="warn"> · предупреждений: {alerts}</span>}
        {floor?.status.state === 'failed' && <span className="warn"> · поток зала не читается: {floor.status.why}</span>}
      </h1>
      <div className="tiles">
        {tiles.map((t) => (
          <TileView key={t.user} t={t} />
        ))}
      </div>
    </>
  )
}
