// The sensor page: the member's chest strap over Web Bluetooth, its heart rate
// and RR written to X2 (docs/design.md, sections 2 and 6).  TODO: step 1 of
// docs/design.md, section 13, fills it.
import type { Client } from '../../lib_x2cli/client'

export function SensorPage(_props: { client: Client | null }) {
  return <h1>Sensor</h1>
}
