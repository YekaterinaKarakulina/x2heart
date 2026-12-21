// The peripheral: serves an emulated strap (src/strap/emu.ts) over a radio,
// as a Polar H10 serves its GATT services:
// - Heart Rate (0x180D): Heart Rate Measurement (0x2A37) notify, Body Sensor
//   Location (0x2A38) read, chest;
// - Battery (0x180F): Battery Level (0x2A19) read and notify.
// A central's subscribe to 0x2A37 connects the strap, so the strap measures
// and sends from then on; its unsubscribe or departure disconnects it.  A drop
// takes the strap out of reach and the radio down for its length: the radio
// stops advertising and drops the centrals it can; after the drop it
// advertises again, and a central still subscribed gets the strap back.
import type { Clock } from '../src/strap/clock.ts'
import type { EmuStrap } from '../src/strap/emu.ts'
import { ParseHrm } from '../src/strap/parse.ts'
import { Rand } from '../src/strap/rand.ts'
import { BATTERY_UUID, HRM_UUID } from '../src/strap/strap.ts'

// The 16-bit UUIDs of the services and characteristics, in the radio's terms.
export const HRS = '180d'
export const HRM = '2a37'
export const BSL = '2a38'
export const BAS = '180f'
export const BAT = '2a19'
export const BSL_CHEST = 1

// What the radio tells the peripheral about the centrals.
export type RadioHandlers = {
  subscribe(char: string): void
  unsubscribe(char: string): void
  // the last central left
  gone(): void
  // the value of a read of 0x2A19
  battery(): number
}

// A BLE peripheral role: bleno.ts on the Mac, DryRadio on a terminal.
export interface Radio {
  // Power the radio on, take the handlers and publish the services.
  start(handlers: RadioHandlers): Promise<void>
  // Advertise name with the Heart Rate service.
  up(name: string): Promise<void>
  // Stop advertising and drop the centrals the radio can.
  down(): Promise<void>
  // Notify the subscribed centrals of a characteristic's value.
  notify(char: string, value: Uint8Array): void
  // Power the radio off.
  stop(): Promise<void>
}

export type PeripheralOpts = {
  strap: EmuStrap
  radio: Radio
  clock: Clock
  name: string // Polar H10 EMU01
  log: (s: string) => void
  battery?: number // 100: the Battery Level before the strap first sends one
  dropsPerHour?: number // 0: the random drops in an hour
  dropSec?: [number, number] // [2, 20]: the range of their length
  seed?: number // 1: the seed of the drop schedule
}

export class Peripheral {
  private o: PeripheralOpts
  private battery: number
  private r: Rand
  private downUntil = 0
  private stopped = false
  private dropStop: (() => void) | null = null
  private contact: boolean | null = null
  private subscribed = false // a central is subscribed to 0x2A37

  constructor(o: PeripheralOpts) {
    this.o = o
    this.battery = o.battery ?? 100
    this.r = new Rand(o.seed ?? 1)
    o.strap.on((ev) => {
      if (ev.kind === 'notify') {
        const bytes = new Uint8Array(ev.value.buffer, ev.value.byteOffset, ev.value.byteLength)
        if (ev.uuid === HRM_UUID) {
          o.radio.notify(HRM, bytes)
        } else if (ev.uuid === BATTERY_UUID) {
          this.battery = bytes[0]
          o.radio.notify(BAT, bytes)
        }
      } else {
        o.log(`strap: link ${ev.kind === 'connected' ? 'up' : 'down'}`)
      }
    })
  }

  async start(): Promise<void> {
    const strap = this.o.strap
    await this.o.radio.start({
      subscribe: (char) => {
        if (char === HRM) {
          this.subscribed = true
          this.Connect()
        }
      },
      unsubscribe: (char) => {
        if (char === HRM) {
          this.subscribed = false
          strap.disconnect()
        }
      },
      gone: () => {
        this.subscribed = false
        strap.disconnect()
      },
      battery: () => this.battery,
    })
    await this.o.radio.up(this.o.name)
    this.o.log(`radio: advertising "${this.o.name}"`)
    this.ScheduleDrop()
  }

  // Take the strap out of reach and the radio down for ms.
  drop(ms: number): void {
    if (this.stopped) {
      return
    }
    const clock = this.o.clock
    const wasDown = clock.now() < this.downUntil
    this.downUntil = Math.max(this.downUntil, clock.now() + ms)
    this.o.strap.drop(ms)
    this.o.log(`drop: out of reach for ${Math.round(ms / 1000)} s`)
    if (!wasDown) {
      void this.o.radio.down()
    }
    // the strap leaves its drop at downUntil; the radio comes back just after
    clock.after(this.downUntil - clock.now() + 100, () => {
      if (!this.stopped && clock.now() >= this.downUntil) {
        void this.o.radio.up(this.o.name).then(() => {
          this.o.log(`radio: advertising "${this.o.name}" again`)
          if (this.subscribed) {
            this.Connect()
          }
        })
      }
    })
  }

  // Take the skin contact off, or give it back to the beat source; return
  // whether the strap has contact now.
  toggleContact(): boolean {
    this.contact = this.contact === null ? false : null
    this.o.strap.setContact(this.contact)
    return this.contact === null
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.dropStop?.()
    this.o.strap.powerOff()
    await this.o.radio.down()
    await this.o.radio.stop()
  }

  private Connect(): void {
    this.o.strap.connect().catch((e) => this.o.log(`strap: ${(e as Error).message}`))
  }

  private ScheduleDrop(): void {
    const wait = this.r.wait((this.o.dropsPerHour ?? 0) / 3600000)
    if (wait !== Infinity) {
      this.dropStop = this.o.clock.after(wait, () => {
        const [lo, hi] = this.o.dropSec ?? [2, 20]
        this.drop(this.r.range(lo, hi) * 1000)
        this.ScheduleDrop()
      })
    }
  }
}

// The radio of --dry: no Bluetooth; a central subscribes at each up, and
// print gets a line per notification with its bytes and what they say.
export class DryRadio implements Radio {
  private h: RadioHandlers | null = null
  private print: (s: string) => void
  private clock: Clock
  private t0: number

  constructor(clock: Clock, print: (s: string) => void) {
    this.clock = clock
    this.print = print
    this.t0 = clock.now()
  }

  async start(h: RadioHandlers): Promise<void> {
    this.h = h
  }

  async up(): Promise<void> {
    this.clock.after(0, () => {
      this.h?.subscribe(HRM)
      this.h?.subscribe(BAT)
    })
  }

  async down(): Promise<void> {
    this.h?.gone()
  }

  notify(char: string, value: Uint8Array): void {
    const t = ((this.clock.now() - this.t0) / 1000).toFixed(1).padStart(7)
    const hex = [...value].map((b) => b.toString(16).padStart(2, '0')).join(' ')
    let what = ''
    if (char === HRM) {
      const m = ParseHrm(new DataView(value.buffer, value.byteOffset, value.byteLength))
      what = `hr ${m.bpm} rr [${m.rrMs.join(' ')}] contact ${m.contact ? 'yes' : 'no'}`
    } else if (char === BAT) {
      what = `battery ${value[0]} %`
    }
    this.print(`${t} s  ${char}  ${hex.padEnd(53)}  ${what}`)
  }

  async stop(): Promise<void> {}
}
