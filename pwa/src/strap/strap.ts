// The strap interface: what a chest strap delivers to the PWA, in the terms of
// Web Bluetooth.  The emulator (emu.ts) implements it today; the live
// transport of step 1 implements it over navigator.bluetooth, and the parser
// (parse.ts) reads the events of both alike.
import type { Clock } from './clock.ts'

// The 128-bit UUIDs Web Bluetooth names the characteristics by.
export const HRM_UUID = '00002a37-0000-1000-8000-00805f9b34fb' // Heart Rate Measurement
export const BATTERY_UUID = '00002a19-0000-1000-8000-00805f9b34fb' // Battery Level

// An event of a strap, stamped with the time of the phone (Clock.now) when it
// arrived:
// - connected: the GATT link is up and the notifications run;
// - notify: the value of a characteristic, as characteristicvaluechanged
//   carries it, or as the read of Battery Level that follows each connect;
// - disconnected: gattserverdisconnected, after a lost link or a disconnect().
export type StrapEvent =
  | { kind: 'connected'; t: number }
  | { kind: 'notify'; t: number; uuid: string; value: DataView }
  | { kind: 'disconnected'; t: number }

export interface Strap {
  // The device name the sensor stream carries, such as polar-h10:A1B2C3.
  readonly dev: string
  // Connect GATT, start the notifications of Heart Rate Measurement and
  // Battery Level, and read Battery Level once; reject when the strap is out
  // of reach.
  connect(): Promise<void>
  // Drop the link; a disconnected event follows.
  disconnect(): void
  // Call fn with each event until the result is called.
  on(fn: (ev: StrapEvent) => void): () => void
}

// Hold the link to a strap up: connect now and after each disconnected event,
// trying again every retryMs while connect() rejects.  The result stops the
// retries and disconnects.
export function KeepConnected(strap: Strap, clock: Clock, retryMs = 2000): () => void {
  let stopped = false
  let cancel: (() => void) | null = null
  const attempt = () => {
    cancel = null
    if (!stopped) {
      strap.connect().catch(() => {
        if (!stopped && cancel === null) {
          cancel = clock.after(retryMs, attempt)
        }
      })
    }
  }
  const off = strap.on((ev) => {
    if (ev.kind === 'disconnected' && !stopped && cancel === null) {
      cancel = clock.after(retryMs, attempt)
    }
  })
  attempt()
  return () => {
    stopped = true
    cancel?.()
    off()
    strap.disconnect()
  }
}
