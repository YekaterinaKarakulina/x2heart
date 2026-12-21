// The live transport: a Strap over the browser's Web Bluetooth
// (navigator.bluetooth), for a BLE chest strap with the Heart Rate Service,
// such as a Polar H10 or the emulator of the human's Mac.  It uses only the
// core of the API that Chrome and the Bluefy browser of iOS share:
// requestDevice with a services filter, gatt.connect, getPrimaryService,
// getCharacteristic, startNotifications, readValue, and the events
// characteristicvaluechanged and gattserverdisconnected.  Assumption: Bluefy
// implements this core; its docs list no subset.
import { realClock, type Clock } from './clock.ts'
import { BATTERY_UUID, HRM_UUID, type Strap, type StrapEvent } from './strap.ts'

export const HRS_UUID = '0000180d-0000-1000-8000-00805f9b34fb' // Heart Rate service
export const BAS_UUID = '0000180f-0000-1000-8000-00805f9b34fb' // Battery service

// The part of the Web Bluetooth types the transport uses; the DOM library of
// TypeScript carries none.
export type BtChar = EventTarget & {
  value?: DataView | null
  startNotifications(): Promise<unknown>
  readValue(): Promise<DataView>
}
export type BtService = { getCharacteristic(uuid: string): Promise<BtChar> }
export type BtServer = { connected: boolean; getPrimaryService(uuid: string): Promise<BtService>; disconnect(): void }
export type BtGatt = BtServer & { connect(): Promise<BtServer> }
export type BtDevice = EventTarget & { id: string; name?: string; gatt?: BtGatt }
export type BtRequest = { filters: { services: string[] }[]; optionalServices?: string[] }
export type Bluetooth = { requestDevice(req: BtRequest): Promise<BtDevice> }

// The browser's Web Bluetooth, or null when it has none (Safari).
export function BrowserBluetooth(): Bluetooth | null {
  return (navigator as unknown as { bluetooth?: Bluetooth }).bluetooth ?? null
}

// Show the browser's chooser of straps that offer the Heart Rate service, and
// return the chosen one; call it from a tap, as the browser demands.  Rejects
// when the browser has no Web Bluetooth or the person cancels.
export async function PickStrap(clock: Clock = realClock): Promise<WebBtStrap> {
  const bt = BrowserBluetooth()
  if (!bt) {
    throw new Error('this browser has no Web Bluetooth')
  }
  const device = await bt.requestDevice({ filters: [{ services: [HRS_UUID] }], optionalServices: [BAS_UUID] })
  return new WebBtStrap(device, clock)
}

// The dev of a strap: its device name, lowercase with dashes for spaces, and
// the id the browser gives the device: polar-h10-a1b2c3d4:<id>.
export function DevOf(device: BtDevice): string {
  const name = (device.name ?? 'strap').trim().replace(/\s+/g, '-').toLowerCase() || 'strap'
  return `${name}:${device.id}`
}

export class WebBtStrap implements Strap {
  readonly dev: string
  private device: BtDevice
  private clock: Clock
  private fns = new Set<(ev: StrapEvent) => void>()
  private up = false
  // the characteristics listened to since the last connect, with their listeners
  private heard: [BtChar, (ev: Event) => void][] = []

  constructor(device: BtDevice, clock: Clock = realClock) {
    this.device = device
    this.clock = clock
    this.dev = DevOf(device)
    device.addEventListener('gattserverdisconnected', () => this.Down())
  }

  async connect(): Promise<void> {
    if (this.up) {
      return
    }
    const gatt = this.device.gatt
    if (!gatt) {
      throw new Error(`${this.dev}: no GATT server`)
    }
    let server: BtServer
    try {
      server = await gatt.connect()
      const hrm = await (await server.getPrimaryService(HRS_UUID)).getCharacteristic(HRM_UUID)
      this.Listen(hrm, HRM_UUID)
      await hrm.startNotifications()
    } catch (e) {
      this.Unlisten()
      gatt.disconnect()
      throw e
    }
    this.up = true
    this.Emit({ kind: 'connected', t: this.clock.now() })
    await this.Battery(server)
  }

  disconnect(): void {
    this.device.gatt?.disconnect()
    this.Down()
  }

  on(fn: (ev: StrapEvent) => void): () => void {
    this.fns.add(fn)
    return () => this.fns.delete(fn)
  }

  // Start the notifications of Battery Level and read it once; a strap with
  // no Battery service sends heart rate alone.
  private async Battery(server: BtServer): Promise<void> {
    try {
      const ch = await (await server.getPrimaryService(BAS_UUID)).getCharacteristic(BATTERY_UUID)
      this.Listen(ch, BATTERY_UUID)
      try {
        await ch.startNotifications()
      } catch {
        // a strap may offer Battery Level only to read
      }
      const value = await ch.readValue()
      if (this.up) {
        this.Emit({ kind: 'notify', t: this.clock.now(), uuid: BATTERY_UUID, value })
      }
    } catch {
      // no Battery service, or the link went down meanwhile
    }
  }

  private Listen(ch: BtChar, uuid: string): void {
    const fn = (ev: Event) => {
      const value = (ev.target as BtChar).value
      if (value && this.up) {
        this.Emit({ kind: 'notify', t: this.clock.now(), uuid, value })
      }
    }
    ch.addEventListener('characteristicvaluechanged', fn)
    this.heard.push([ch, fn])
  }

  private Unlisten(): void {
    for (const [ch, fn] of this.heard.splice(0)) {
      ch.removeEventListener('characteristicvaluechanged', fn)
    }
  }

  private Down(): void {
    this.Unlisten()
    if (this.up) {
      this.up = false
      this.Emit({ kind: 'disconnected', t: this.clock.now() })
    }
  }

  private Emit(ev: StrapEvent): void {
    for (const fn of this.fns) {
      fn(ev)
    }
  }
}
