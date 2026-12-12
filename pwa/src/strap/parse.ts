// The parser: turns the events of a strap into records, the input of the
// writer of the hr and sensor streams (docs/design.md, sections 4 and 5).
// It reads the bytes of the Bluetooth Heart Rate Service, so the live strap
// and the emulator share it.
import { BATTERY_UUID, HRM_UUID, type StrapEvent } from './strap.ts'

// One Heart Rate Measurement (0x2A37):
// - bpm: the heart rate the strap computed; 0 while it has no skin contact;
// - rrMs: the RR intervals of the beats since the last notification, in
//   milliseconds rounded from the strap's 1/1024 s;
// - contact: skin contact, or null when the strap reports none;
// - energyKJ: the energy expended, when the strap sends it (a Polar H10
//   does not).
export type Hrm = { bpm: number; rrMs: number[]; contact: boolean | null; energyKJ?: number }

// A record of a strap, stamped with the time of the phone:
// - hr: one Heart Rate Measurement;
// - battery: the Battery Level (0x2A19) in percent;
// - link: the link went up or down.
export type StrapRecord =
  | ({ kind: 'hr'; t: number } & Hrm)
  | { kind: 'battery'; t: number; battery: number }
  | { kind: 'link'; t: number; link: 'up' | 'down' }

// The bits of the flags byte of 0x2A37.
const HR_U16 = 0x01
const CONTACT_DETECTED = 0x02
const CONTACT_SUPPORTED = 0x04
const ENERGY = 0x08
const RR = 0x10

// Decode a Heart Rate Measurement; throw a RangeError when it is too short
// for its flags.
export function ParseHrm(v: DataView): Hrm {
  const flags = v.getUint8(0)
  let off = 1
  let bpm: number
  if (flags & HR_U16) {
    bpm = v.getUint16(off, true)
    off += 2
  } else {
    bpm = v.getUint8(off)
    off += 1
  }
  const ret: Hrm = {
    bpm,
    rrMs: [],
    contact: flags & CONTACT_SUPPORTED ? (flags & CONTACT_DETECTED) !== 0 : null,
  }
  if (flags & ENERGY) {
    ret.energyKJ = v.getUint16(off, true)
    off += 2
  }
  if (flags & RR) {
    for (; off + 2 <= v.byteLength; off += 2) {
      ret.rrMs.push(Math.round((v.getUint16(off, true) * 1000) / 1024))
    }
  }
  return ret
}

// Decode a Battery Level: percent, 0-100.
export function ParseBattery(v: DataView): number {
  return v.getUint8(0)
}

// Turn an event of a strap into its record; null for a characteristic the
// parser does not read.
export function ParseEvent(ev: StrapEvent): StrapRecord | null {
  if (ev.kind === 'connected') {
    return { kind: 'link', t: ev.t, link: 'up' }
  }
  if (ev.kind === 'disconnected') {
    return { kind: 'link', t: ev.t, link: 'down' }
  }
  if (ev.uuid === HRM_UUID) {
    return { kind: 'hr', t: ev.t, ...ParseHrm(ev.value) }
  }
  if (ev.uuid === BATTERY_UUID) {
    return { kind: 'battery', t: ev.t, battery: ParseBattery(ev.value) }
  }
  return null
}
