// A fake navigator.bluetooth for pnpm check:sensor: one emulated Polar H10
// (src/strap/emu.ts) behind the Web Bluetooth objects the page's transport
// (src/strap/webbt.ts) calls.  check/sensor.ts bundles this file with esbuild
// and runs it in the page before the page's own scripts.  window.fakeStrap
// lets the check take the strap out of reach and read what the page asked.
import { RandomWorkout, WorkoutSource } from '../src/strap/beats.ts'
import { realClock } from '../src/strap/clock.ts'
import { EmuStrap } from '../src/strap/emu.ts'
import type { BtRequest } from '../src/strap/webbt.ts'

const HRS = '0000180d-0000-1000-8000-00805f9b34fb'
const BAS = '0000180f-0000-1000-8000-00805f9b34fb'
const HRM = '00002a37-0000-1000-8000-00805f9b34fb'
const BATTERY = '00002a19-0000-1000-8000-00805f9b34fb'

class FakeChar extends EventTarget {
  value: DataView | null = null
  notifying = false
  async startNotifications(): Promise<FakeChar> {
    this.notifying = true
    return this
  }
  async readValue(): Promise<DataView> {
    if (!this.value) {
      throw new Error('no value yet')
    }
    return this.value
  }
}

const fake = {
  requests: [] as BtRequest[],
  connects: 0,
  emu: null as EmuStrap | null,
  // take the strap out of reach for ms, as a member walking away does
  drop(ms: number): void {
    fake.emu?.drop(ms)
  },
}
;(window as unknown as { fakeStrap: typeof fake }).fakeStrap = fake

function Device(): EventTarget {
  const emu = new EmuStrap({
    clock: realClock,
    source: new WorkoutSource({ seed: 7, restBpm: 60, maxBpm: 185, profile: RandomWorkout(7) }),
    dev: 'polar-h10:EMU01',
    battery: 80,
  })
  fake.emu = emu
  const chars: Record<string, FakeChar> = { [HRM]: new FakeChar(), [BATTERY]: new FakeChar() }
  const services: Record<string, Record<string, FakeChar>> = { [HRS]: { [HRM]: chars[HRM] }, [BAS]: { [BATTERY]: chars[BATTERY] } }
  const device = new EventTarget() as EventTarget & { id: string; name: string; gatt: object }
  const server = {
    get connected() {
      return emu.up
    },
    async connect() {
      await emu.connect()
      fake.connects++
      return server
    },
    disconnect() {
      emu.disconnect()
    },
    async getPrimaryService(uuid: string) {
      const svc = services[uuid]
      if (!svc || !emu.up) {
        throw new Error(`no service ${uuid}`)
      }
      return {
        async getCharacteristic(c: string) {
          if (!svc[c]) {
            throw new Error(`no characteristic ${c}`)
          }
          return svc[c]
        },
      }
    },
  }
  device.id = 'aGVhcnQtZW11MDE='
  device.name = 'Polar H10 EMU01'
  device.gatt = server
  emu.on((ev) => {
    if (ev.kind === 'notify') {
      const ch = chars[ev.uuid]
      ch.value = ev.value
      if (ch.notifying) {
        ch.dispatchEvent(new Event('characteristicvaluechanged'))
      }
    } else if (ev.kind === 'disconnected') {
      for (const ch of Object.values(chars)) {
        ch.notifying = false
      }
      device.dispatchEvent(new Event('gattserverdisconnected'))
    }
  })
  return device
}

Object.defineProperty(navigator, 'bluetooth', {
  value: {
    async requestDevice(req: BtRequest) {
      fake.requests.push(req)
      return Device()
    },
  },
})
