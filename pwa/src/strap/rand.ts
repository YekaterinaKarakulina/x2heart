// A seeded random source (mulberry32): one seed gives one run of an emulated
// strap or a workout, so a failing check repeats.

export class Rand {
  private s: number

  constructor(seed: number) {
    this.s = seed >>> 0
  }

  // A uniform number in [0, 1).
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0
    let x = this.s
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }

  // A uniform number in [lo, hi).
  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next()
  }

  // A normal number with mean 0 and deviation 1 (Box-Muller).
  normal(): number {
    const u = 1 - this.next()
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.next())
  }

  // True with probability p.
  chance(p: number): boolean {
    return this.next() < p
  }

  // The wait until the next event of a Poisson process of rate per ms.
  wait(rate: number): number {
    return rate > 0 ? -Math.log(1 - this.next()) / rate : Infinity
  }

  // A new source whose sequence depends on this one's seed and the tag.
  fork(tag: number): Rand {
    return new Rand(Math.imul(this.s ^ tag, 0x9e3779b1) ^ (tag >>> 3))
  }
}
