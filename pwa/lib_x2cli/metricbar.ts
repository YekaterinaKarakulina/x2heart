// Copyright (C) 2026 AlgoX2 Corp
//
// License: Apache
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// Target: tslib_x2cli (custom) -- The TypeScript client of X2: the x2cli library, its loop, its tools and its tests
// Source: ts/lib_x2cli/metricbar.ts
//

// Bars of a metric block: decode x2.MetricBlockMsg.data into one bar per
// period and the digits of its values, and turn a bar's values into numbers.
// TypeScript port of the decoder in cpp/lib_x2prot/metric.cpp, which
// describes the encoding; the
// lib_x2prot.MetricBarCodec unittest and metricbar.test.ts pin the same bytes.
import * as x2 from "../gen/x2_gen";

const MASK64 = (1n << 64n) - 1n;

// The bars of one block and the decimal digits of their values.
export interface MetricBlockBars {
  bar: x2.MetricBar[];
  digits: number;
}

// Return VALUE, a bar's value or sum of DIGITS decimal digits, as a number.
export function metricValue(value: bigint, digits: number): number {
  return Number(value) / 10 ** digits;
}

// Read one varint from DATA at POS.off and advance POS.off past it. Return
// null when DATA ends inside it, or it names a value wider than 64 bits.
function readVarint(data: Uint8Array, pos: { off: number }): bigint | null {
  let value = 0n;
  let shift = 0n;
  let stop = false;
  let overflow = false;
  let off = pos.off;
  while (!stop && !overflow && shift < 64n && off < data.length) {
    const group = BigInt(data[off] & 0x7f);
    stop = (data[off] & 0x80) === 0;
    overflow = (group << shift) > MASK64;
    value |= group << shift;
    shift += 7n;
    off++;
  }
  const ok = stop && !overflow;
  if (ok) {
    pos.off = off;
  }
  return ok ? value : null;
}

// Set the field of BAR that column COL of the encoding carries from VALUE, the
// column's u64.  Columns 1 and 2 read the end value, so column 0 is set first,
// and the three values are signed.
function setColumnValue(bar: x2.MetricBar, col: number, value: bigint): void {
  if (col === 0) {
    bar.vend = BigInt.asIntN(64, value);
  } else if (col === 1) {
    bar.vmax = BigInt.asIntN(64, bar.vend + value);
  } else if (col === 2) {
    bar.vmin = BigInt.asIntN(64, bar.vend - value);
  } else if (col === 3) {
    bar.vsum = value;
  } else if (col === 4) {
    bar.nsec = value;
  } else {
    bar.n = value;
  }
}

// Read column COL of every bar in BAR from DATA at POS.off, and advance
// POS.off past it. Return false when DATA ends inside the column, or a run
// reaches past the last bar.
function decodeColumn(data: Uint8Array, pos: { off: number }, bar: x2.MetricBar[], col: number): boolean {
  let ibar = 0;
  let prev = 0n;
  let lasttoken = 0n;
  let pair = false;
  let ok = true;
  while (ok && ibar < bar.length) {
    const token = readVarint(data, pos);
    let nrepeat = 0n;
    ok = token !== null;
    if (ok && pair && token === lasttoken) {
      const count = readVarint(data, pos);
      ok = count !== null && count <= BigInt(bar.length - ibar - 1);
      nrepeat = count ?? 0n;
      pair = false;
    } else {
      lasttoken = token ?? 0n;
      pair = true;
    }
    const delta = ((token ?? 0n) >> 1n) ^ (-((token ?? 0n) & 1n) & MASK64);
    for (let k = 0n; ok && k <= nrepeat; k++) {
      prev = (prev + delta) & MASK64;
      setColumnValue(bar[ibar], col, prev);
      ibar++;
    }
  }
  return ok;
}

// Decode DATA, the encoding of x2.MetricBlockMsg.data, into NBAR bars, one per
// period from the message's tfirst, and the decimal digits of their values.
// Return null when DATA does not hold exactly NBAR bars, followed by nothing or
// by digits from 1 to 9.
export function decodeMetricBar(data: Uint8Array, nbar: number): MetricBlockBars | null {
  const bar: x2.MetricBar[] = Array.from({ length: nbar }, () => new x2.MetricBar());
  const pos = { off: 0 };
  let ok = true;
  let digits = 0n;
  for (let col = 0; ok && col < 6; col++) {
    ok = decodeColumn(data, pos, bar, col);
  }
  if (ok && pos.off < data.length) {
    digits = readVarint(data, pos) ?? 0n;
    ok = digits >= 1n && digits <= 9n;
  }
  return ok && pos.off === data.length ? { bar, digits: Number(digits) } : null;
}
