// The clock a strap runs on: the emulator times its beats, notifications and
// drops by it, and the transports stamp each event with its now().  The gym
// passes realClock; a test passes a SimClock, which runs an hour of a workout
// in well under a second.

export interface Clock {
  // Milliseconds since the epoch.
  now(): number
  // Call fn once after ms; the result cancels the call.
  after(ms: number, fn: () => void): () => void
}

export const realClock: Clock = {
  now: () => Date.now(),
  after(ms, fn) {
    const id = setTimeout(fn, ms)
    return () => clearTimeout(id)
  },
}

// A clock that moves only when run() moves it, firing each due timer in time
// order.  Between timers run() lets pending promise callbacks finish, so code
// that awaits a connect() and then sets a timer sees the time of its own
// timer.
export class SimClock implements Clock {
  private t: number
  private seq = 0
  private timers: { at: number; seq: number; fn: () => void }[] = []

  constructor(t0 = Date.UTC(2026, 11, 11, 18)) {
    this.t = t0
  }

  now(): number {
    return this.t
  }

  after(ms: number, fn: () => void): () => void {
    const timer = { at: this.t + Math.max(0, ms), seq: this.seq++, fn }
    this.timers.push(timer)
    return () => {
      const i = this.timers.indexOf(timer)
      if (i >= 0) {
        this.timers.splice(i, 1)
      }
    }
  }

  // Move the time ms ahead, firing the timers due on the way.
  async run(ms: number): Promise<void> {
    const end = this.t + ms
    await Settle()
    for (;;) {
      let next = -1
      for (let i = 0; i < this.timers.length; i++) {
        const tm = this.timers[i]
        if (tm.at <= end && (next < 0 || tm.at < this.timers[next].at || (tm.at === this.timers[next].at && tm.seq < this.timers[next].seq))) {
          next = i
        }
      }
      if (next < 0) {
        break
      }
      const [tm] = this.timers.splice(next, 1)
      this.t = tm.at
      tm.fn()
      await Settle()
    }
    this.t = end
  }
}

// Let the promise callbacks queued now, and the ones they queue, run.
async function Settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}
