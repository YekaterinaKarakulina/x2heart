// The radio of the Mac: a BLE peripheral through @stoprocent/bleno, whose
// package carries a universal darwin binary over CoreBluetooth, so the Mac
// needs Node alone, with no compiler.  The emulator package installs bleno;
// a checkout of x2heart does not, and --dry needs none.
//
// CoreBluetooth gives a peripheral no call that drops a central's link, so on
// the Mac down() stops advertising alone: a connected central keeps its link
// and hears silence until the drop ends.  Turning the Mac's Bluetooth off, or
// carrying the phone out of range, drops the link itself.
//
// Assumption: iOS may show the Mac's own name in Bluefy's chooser instead of
// the advertised name; the chooser lists the Mac as it offers 0x180D.
import { createRequire } from 'node:module'
import { BAS, BAT, BSL, BSL_CHEST, HRM, HRS, type Radio, type RadioHandlers } from './serve.ts'

// The part of bleno's API the radio uses.
type Callback = (result: number, data?: Buffer) => void
type CharOpts = {
  uuid: string
  properties: string[]
  descriptors?: unknown[]
  onReadRequest?: (conn: unknown, offset: number, cb: Callback) => void
  onSubscribe?: (conn: unknown, max: number, update: (data: Buffer) => void) => void
  onUnsubscribe?: (conn: unknown) => void
}
type Char = object
type Bleno = {
  state: string
  PrimaryService: new (o: { uuid: string; characteristics: Char[] }) => unknown
  Characteristic: new (o: CharOpts) => Char
  on(ev: string, fn: (...args: unknown[]) => void): void
  waitForPoweredOnAsync(timeoutMs: number): Promise<void>
  startAdvertisingAsync(name: string, uuids: string[]): Promise<void>
  stopAdvertisingAsync(): Promise<void>
  setServicesAsync(services: unknown[]): Promise<void>
  disconnect(): void
  stop(): void
}

export class BlenoRadio implements Radio {
  private bleno: Bleno | null = null
  private h: RadioHandlers | null = null
  // the centrals subscribed to each characteristic, with the function that
  // notifies each
  private subs = new Map<string, Map<unknown, (data: Buffer) => void>>()
  private log: (s: string) => void

  constructor(log: (s: string) => void) {
    this.log = log
  }

  async start(h: RadioHandlers): Promise<void> {
    this.h = h
    let bleno: Bleno
    try {
      bleno = createRequire(import.meta.url)('@stoprocent/bleno') as Bleno
    } catch (e) {
      throw new Error(`@stoprocent/bleno does not load (${(e as Error).message}); run the emulator from its package, or with --dry`)
    }
    this.bleno = bleno
    bleno.on('stateChange', (s) => this.log(`radio: Bluetooth ${s}`))
    bleno.on('accept', (addr) => this.log(`radio: central ${addr} connected`))
    bleno.on('servicesSetError', (e) => this.log(`radio: a service was refused (${String(e)})`))
    bleno.on('disconnect', (addr) => {
      this.log(`radio: central ${addr} left`)
      this.subs.clear()
      h.gone()
    })
    try {
      await bleno.waitForPoweredOnAsync(30000)
    } catch {
      throw new Error(`Bluetooth is ${bleno.state}: turn it on, and allow the terminal app in System Settings > Privacy & Security > Bluetooth`)
    }
    const C = bleno.Characteristic
    const hrm = new C({
      uuid: HRM,
      properties: ['notify'],
      onSubscribe: (conn, _max, update) => this.Sub(HRM, conn, update),
      onUnsubscribe: (conn) => this.Unsub(HRM, conn),
    })
    const bsl = new C({
      uuid: BSL,
      properties: ['read'],
      onReadRequest: (_conn, _off, cb) => cb(0, Buffer.from([BSL_CHEST])),
    })
    const bat = new C({
      uuid: BAT,
      properties: ['read', 'notify'],
      onReadRequest: (_conn, _off, cb) => cb(0, Buffer.from([h.battery()])),
      onSubscribe: (conn, _max, update) => this.Sub(BAT, conn, update),
      onUnsubscribe: (conn) => this.Unsub(BAT, conn),
    })
    // CoreBluetooth adds each service alone and reports each; the promise
    // follows the first, Heart Rate.  Assumption: macOS may refuse the
    // Battery service (CBErrorUUIDNotAllowed), and the strap then serves
    // heart rate alone, which #/sensor accepts.
    const P = bleno.PrimaryService
    await bleno.setServicesAsync([new P({ uuid: HRS, characteristics: [hrm, bsl] }), new P({ uuid: BAS, characteristics: [bat] })])
  }

  async up(name: string): Promise<void> {
    await this.bleno!.startAdvertisingAsync(name, [HRS])
  }

  async down(): Promise<void> {
    const b = this.bleno
    if (b) {
      await b.stopAdvertisingAsync().catch(() => {})
      b.disconnect()
    }
  }

  notify(char: string, value: Uint8Array): void {
    for (const update of this.subs.get(char)?.values() ?? []) {
      update(Buffer.from(value))
    }
  }

  async stop(): Promise<void> {
    this.bleno?.stop()
  }

  private Sub(char: string, conn: unknown, update: (data: Buffer) => void): void {
    let s = this.subs.get(char)
    if (!s) {
      this.subs.set(char, (s = new Map()))
    }
    s.set(conn, update)
    this.log(`radio: a central subscribed to ${char}`)
    this.h?.subscribe(char)
  }

  private Unsub(char: string, conn: unknown): void {
    const s = this.subs.get(char)
    s?.delete(conn)
    this.log(`radio: a central unsubscribed from ${char}`)
    if (!s?.size) {
      this.subs.delete(char)
      this.h?.unsubscribe(char)
    }
  }
}
