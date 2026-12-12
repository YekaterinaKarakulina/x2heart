// The checks of the strap emulator and the parser: pnpm test:strap runs them
// under node --test.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RecordingSource, WorkoutSource, type Beat, type BeatSource } from './beats.ts'
import { SimClock } from './clock.ts'
import { EmuStrap } from './emu.ts'
import { ParseEvent, ParseHrm, type StrapRecord } from './parse.ts'
import { Rand } from './rand.ts'
import { BATTERY_UUID, HRM_UUID, KeepConnected } from './strap.ts'

function View(...bytes: number[]): DataView {
  return new DataView(new Uint8Array(bytes).buffer)
}

// The RR in ms that a beat of rrMs reaches the parser as, through 1/1024 s.
function OnWire(rrMs: number): number {
  return Math.round((Math.round((rrMs * 1024) / 1000) * 1000) / 1024)
}

// A beat source that logs each beat it gives.
function Logged(src: BeatSource): { src: BeatSource; beats: Beat[] } {
  const beats: Beat[] = []
  return {
    beats,
    src: {
      next() {
        const b = src.next()
        if (b) {
          beats.push(b)
        }
        return b
      },
    },
  }
}

function Collect(emu: EmuStrap): StrapRecord[] {
  const ret: StrapRecord[] = []
  emu.on((ev) => {
    const rec = ParseEvent(ev)
    if (rec) {
      ret.push(rec)
    }
  })
  return ret
}

function Hr(recs: StrapRecord[]) {
  return recs.flatMap((r) => (r.kind === 'hr' ? [r] : []))
}

function RandomRr(n: number, seed: number): number[] {
  const r = new Rand(seed)
  return Array.from({ length: n }, () => r.range(400, 1100))
}

test('parse hand-written Heart Rate Measurements', () => {
  // 1. Check that uint8 heart rate with contact and one RR of 1024/1024 s parses.
  assert.deepEqual(ParseHrm(View(0x16, 80, 0x00, 0x04)), { bpm: 80, rrMs: [1000], contact: true })
  // 2. Check that uint8 heart rate with contact supported, none detected and no RR parses.
  assert.deepEqual(ParseHrm(View(0x04, 0)), { bpm: 0, rrMs: [], contact: false })
  // 3. Check that a strap with no contact support gives contact null, even with bit 1 set.
  assert.deepEqual(ParseHrm(View(0x00, 61)), { bpm: 61, rrMs: [], contact: null })
  assert.deepEqual(ParseHrm(View(0x02, 61)), { bpm: 61, rrMs: [], contact: null })
  // 4. Check that uint16 heart rate parses, little-endian, with and without RR.
  assert.deepEqual(ParseHrm(View(0x07, 0x2c, 0x01)), { bpm: 300, rrMs: [], contact: true })
  assert.deepEqual(ParseHrm(View(0x15, 0x2c, 0x01, 0x00, 0x02, 0xcd, 0x00)), { bpm: 300, rrMs: [500, 200], contact: false })
  // 5. Check that the energy field is read and skipped before the RRs.
  assert.deepEqual(ParseHrm(View(0x1e, 128, 0x10, 0x00, 0xe0, 0x01)), { bpm: 128, rrMs: [469], contact: true, energyKJ: 16 })
  // 6. Check that a measurement too short for its flags throws.
  assert.throws(() => ParseHrm(View(0x01, 0x2c)), RangeError)
  // 7. Check that Battery Level and the link events parse into records.
  assert.deepEqual(ParseEvent({ kind: 'notify', t: 5, uuid: BATTERY_UUID, value: View(64) }), { kind: 'battery', t: 5, battery: 64 })
  assert.deepEqual(ParseEvent({ kind: 'notify', t: 6, uuid: HRM_UUID, value: View(0x06, 70) }), { kind: 'hr', t: 6, bpm: 70, rrMs: [], contact: true })
  assert.deepEqual(ParseEvent({ kind: 'connected', t: 7 }), { kind: 'link', t: 7, link: 'up' })
  assert.deepEqual(ParseEvent({ kind: 'disconnected', t: 8 }), { kind: 'link', t: 8, link: 'down' })
})

test('the emulator sends the RRs of a recording, once each, in order', async () => {
  const clock = new SimClock()
  const t0 = clock.now()
  const rr = RandomRr(300, 3)
  const emu = new EmuStrap({ clock, source: RecordingSource(rr), battery: 64, drainPerHour: 0 })
  const recs = Collect(emu)
  await emu.connect()
  await clock.run(rr.reduce((a, b) => a + b, 0) + 5000)
  // 1. Check that the link goes up, the battery reads 64, and the strap powers off at the end.
  assert.deepEqual(recs[0], { kind: 'link', t: t0, link: 'up' })
  assert.deepEqual(recs[1], { kind: 'battery', t: t0, battery: 64 })
  assert.equal(recs.at(-1)?.kind, 'link')
  // 2. Check that the RRs arrive once each, in order, about once a second.
  const hr = Hr(recs)
  assert.deepEqual(hr.flatMap((r) => r.rrMs), rr.map(OnWire))
  assert.ok(hr.length > 200 && hr.every((r, i) => i === 0 || r.t - hr[i - 1].t === 1000))
  // 3. Check that each measurement has contact and the heart rate of the RRs.
  assert.ok(hr.every((r) => r.contact === true && r.bpm >= 54 && r.bpm <= 150))
})

test('the emulator gives the beats, contact and battery of a generated workout', async () => {
  const clock = new SimClock()
  const t0 = clock.now()
  const gen = new WorkoutSource({ seed: 11, restBpm: 55, maxBpm: 185, contactLossPerHour: 20, premature: 0.01 })
  const log = Logged(gen)
  const emu = new EmuStrap({ clock, source: log.src, battery: 90, drainPerHour: 30, bpmBeats: 5 })
  const recs = Collect(emu)
  await emu.connect()
  await clock.run(4 * 3600 * 1000)
  const hr = Hr(recs)
  // 1. Check that the RRs of the beats with contact arrive, once each, in order.
  assert.deepEqual(hr.flatMap((r) => r.rrMs), log.beats.filter((b) => b.contact).map((b) => OnWire(b.rrMs)))
  // 2. Check that each measurement carries the contact of the last beat before it, and heart rate 0 before the first beat and without contact.
  const times: number[] = []
  log.beats.reduce((t, b) => (times.push(t + b.rrMs), t + b.rrMs), t0)
  let lost = 0
  for (const r of hr) {
    let i = times.length - 1
    while (i >= 0 && times[i] > r.t) {
      i--
    }
    assert.equal(r.contact, i < 0 || log.beats[i].contact)
    if (i < 0) {
      assert.equal(r.bpm, 0)
    } else if (!r.contact) {
      lost++
      assert.equal(r.bpm, 0)
    } else {
      assert.ok(r.bpm >= 55 && r.bpm <= 185, `bpm ${r.bpm}`)
    }
  }
  assert.ok(lost > 30, `${lost} measurements without contact`)
  // 3. Check that the battery falls one percent at a time from 90, as the drain gives.
  const bat = recs.flatMap((r) => (r.kind === 'battery' ? [r.battery] : []))
  assert.equal(bat[0], 90)
  assert.ok(bat.every((b, i) => i === 0 || b === bat[i - 1] - 1))
  const hours = (hr.at(-1)!.t - t0) / 3600000
  assert.ok(Math.abs(bat.at(-1)! - (90 - 30 * hours)) <= 1)
})

test('a drop loses the beats while the link is down and KeepConnected restores it', async () => {
  const clock = new SimClock()
  const rr = RandomRr(600, 5)
  const emu = new EmuStrap({ clock, source: RecordingSource(rr), drainPerHour: 0 })
  const recs = Collect(emu)
  const stop = KeepConnected(emu, clock, 1000)
  await clock.run(60000)
  emu.drop(5000)
  // 1. Check that connect() rejects during the drop.
  await assert.rejects(emu.connect())
  await clock.run(rr.reduce((a, b) => a + b, 0))
  stop()
  // 2. Check that the link went down once at the drop and up again after it.
  const links = recs.flatMap((r) => (r.kind === 'link' ? [r] : []))
  assert.deepEqual(links.map((l) => l.link), ['up', 'down', 'up', 'down'])
  assert.ok(links[2].t - links[1].t >= 5000 && links[2].t - links[1].t <= 7000)
  // 3. Check that the RRs that arrive are the source with one gap: none duplicated, none reordered.
  const got = Hr(recs).flatMap((r) => r.rrMs)
  const want = rr.map(OnWire)
  let head = 0
  while (got[head] === want[head]) {
    head++
  }
  const tail = got.length - head
  assert.deepEqual(got.slice(head), want.slice(want.length - tail))
  const gap = want.length - got.length
  assert.ok(gap >= 5 && gap <= 12, `${gap} beats lost`)
})

test('a seed repeats the random drops', async () => {
  const run = async () => {
    const clock = new SimClock()
    const emu = new EmuStrap({ clock, source: RecordingSource(RandomRr(900, 8)), seed: 42, dropsPerHour: 60 })
    const recs = Collect(emu)
    KeepConnected(emu, clock, 1000)
    await clock.run(800000)
    return recs
  }
  const a = await run()
  // 1. Check that the strap dropped its link several times.
  assert.ok(a.filter((r) => r.kind === 'link' && r.link === 'down').length >= 4)
  // 2. Check that a second run with the seed gives the same records.
  assert.deepEqual(await run(), a)
})

test('a generated workout keeps the heart rate between rest and max, with premature beats at the set rate', () => {
  const opts = { seed: 3, restBpm: 58, maxBpm: 176, premature: 0.01, contactLossPerHour: 0 }
  const gen = new WorkoutSource(opts)
  const beats: Beat[] = []
  const hrs: number[] = []
  for (let b = gen.next(); b; b = gen.next()) {
    beats.push(b)
    hrs.push(gen.hr)
  }
  // 1. Check that the sinus heart rate and RR stay between rest and max.
  assert.ok(hrs.every((h) => h >= 58 && h <= 176))
  const sinus = beats.filter((b) => !b.kind)
  assert.ok(sinus.every((b) => b.rrMs >= 60000 / 176 - 1e-9 && b.rrMs <= 60000 / 58 + 1e-9))
  // 2. Check that the heart rate follows the load: near rest at the start, high in the intervals.
  assert.ok(hrs[0] < 62 && Math.max(...hrs) > 58 + 0.75 * (176 - 58))
  // 3. Check that the premature beats come at the set rate, each with a pause after it.
  const prem = beats.flatMap((b, i) => (b.kind === 'premature' ? [i] : []))
  const rate = prem.length / beats.length
  assert.ok(rate > 0.007 && rate < 0.013, `rate ${rate}`)
  for (const i of prem) {
    assert.equal(beats[i + 1]?.kind, 'pause')
    const share = beats[i].rrMs / (beats[i].rrMs + beats[i + 1].rrMs)
    assert.ok(Math.abs(share - 0.3) < 1e-9)
  }
  // 4. Check that the beat-to-beat variability shrinks under load.
  const rmssd = (sel: (h: number) => boolean) => {
    const d: number[] = []
    for (let i = 1; i < beats.length; i++) {
      if (!beats[i].kind && !beats[i - 1].kind && sel(hrs[i])) {
        d.push((beats[i].rrMs - beats[i - 1].rrMs) ** 2)
      }
    }
    return Math.sqrt(d.reduce((a, b) => a + b, 0) / d.length)
  }
  assert.ok(rmssd((h) => h < 80) > 2 * rmssd((h) => h > 150))
  // 5. Check that the seed repeats the workout.
  const again = new WorkoutSource(opts)
  assert.deepEqual(beats.slice(0, 500), Array.from({ length: 500 }, () => again.next()))
})
