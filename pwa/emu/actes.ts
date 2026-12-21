// The ACTES recordings: beat-to-beat RR of 18 maximal graded cycle-ergometer
// tests of teen athletes, PhysioNet actes-cycloergometer-exercise 1.0.0
// (ODC-By 1.0).  test_measure.csv holds the columns ID,time,RR,VO2,power, one
// row per beat; a row with no RR carries VO2 alone, and an RR of seconds marks
// a gap in the recording.  The emulator fetches the file once into the user's
// cache directory and plays one test as a beat source.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'
import type { Beat, BeatSource } from '../src/strap/beats.ts'

export const ACTES_URL = 'https://physionet.org/files/actes-cycloergometer-exercise/1.0.0/test_measure.csv'
export const ACTES_TESTS = 18
export const ACTES_CREDIT = `data: Chabert C, Mongin D, Hermand E, Collado A, Hue O. Cardiorespiratory measurement from
  graded cycloergometer exercise testing (version 1.0.0). PhysioNet. 2022.
  https://doi.org/10.13026/2qs3-kh43, under the Open Data Commons Attribution License 1.0;
  PhysioNet: Goldberger A, et al. Circulation 101(23), e215-e220, 2000.`

// The longest RR the emulator plays as a beat; a longer one is a gap in the
// recording, which it plays as that long a stretch with no skin contact.
export const GAP_MS = 2000

// The beats of test id (1-18) of test_measure.csv, in order: a row with no RR
// gives no beat, and an RR above GAP_MS gives a beat with no contact.
export function ParseActes(csv: string, id: number): Beat[] {
  const lines = csv.split(/\r?\n/)
  const head = lines[0].split(',').map((s) => s.trim())
  const iId = head.indexOf('ID')
  const iRr = head.indexOf('RR')
  if (iId < 0 || iRr < 0) {
    throw new Error('test_measure.csv: no ID or RR column')
  }
  const ret: Beat[] = []
  for (const line of lines.slice(1)) {
    const f = line.split(',')
    if (Number(f[iId]) !== id) {
      continue
    }
    const rr = Number(f[iRr])
    if (f[iRr] === undefined || f[iRr].trim() === '' || !(rr > 0)) {
      continue
    }
    ret.push({ rrMs: rr, contact: rr <= GAP_MS })
  }
  return ret
}

// Play beats in order, from the start again after the last when loop is set.
export function BeatsSource(beats: readonly Beat[], loop = false): BeatSource {
  let i = 0
  return {
    next() {
      if (i >= beats.length && loop && beats.length > 0) {
        i = 0
      }
      return i < beats.length ? beats[i++] : null
    },
  }
}

// The cache directory of the emulator: ~/Library/Caches/x2heart-emu on macOS,
// $XDG_CACHE_HOME/x2heart-emu or ~/.cache/x2heart-emu elsewhere.
export function CacheDir(): string {
  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Caches', 'x2heart-emu')
  }
  return join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'x2heart-emu')
}

// The text of test_measure.csv from dir, fetched from PhysioNet on the first
// call; log tells what happens.
export async function LoadActesCsv(dir: string, log: (s: string) => void, fetchFn: typeof fetch = fetch): Promise<string> {
  const file = join(dir, 'test_measure.csv')
  if (existsSync(file)) {
    return readFileSync(file, 'utf8')
  }
  log(`fetching ${ACTES_URL} into ${dir}`)
  const res = await fetchFn(ACTES_URL)
  if (!res.ok) {
    throw new Error(`${ACTES_URL}: HTTP ${res.status}`)
  }
  const text = await res.text()
  ParseActes(text, 1) // throws on a file of another shape
  mkdirSync(dir, { recursive: true })
  writeFileSync(`${file}.part`, text)
  renameSync(`${file}.part`, file)
  return text
}
