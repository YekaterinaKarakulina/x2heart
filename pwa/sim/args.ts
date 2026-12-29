// The options pnpm sim and pnpm sim:check share: where X2 is and how the gym
// runs.
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { FakeGw } from './fakegw.ts'
import { InstanceTarget, type Target } from './cluster.ts'
import { GYM_DEFAULTS, type GymOpts } from './gym.ts'
import { Range } from './club.ts'

export const USAGE = `options:
  --initdir <dir>       write to the instance in <dir> as root (pnpm sim: default $X2INITDIR)
  --gw <host:port|url>  write to this gateway, host:port or a ws:// or wss:// URL
                        (wss://2-29-187-39.sslip.io/.well-known/x2);
                        --token <id.secret> logs in, --env <cluster> checks it
  --token-file <file>   with --gw, log in with the token in <file>, which keeps it off the
                        command line that pnpm and systemd echo
  --fake                write to the fake gateway in this process (fakegw.ts)
  --n <members>         members on the floor (${GYM_DEFAULTS.n})
  --sec <s>             length of the run; 0 runs until every workout ends, or with --continuous
                        until SIGTERM or SIGINT, which end every workout on the floor
  --continuous          keep --n members on the floor: a member whose workout ends leaves, and
                        1-5 minutes later another member of the pool arrives with a new workout
  --pool <members>      with --continuous, the members of the club (2 × --n); with --hours, as many
                        as a peak of --n members on the floor takes (about 19 × --n)
  --hours <open>-<close>  run the club: the pool trains a few days a week within these hours of
                        the club's local time, and the floor follows the hour, up to about --n
                        members at the evening peak; until SIGTERM or SIGINT, or --sec
  --tz <zone>           with --hours, the club's time zone (${GYM_DEFAULTS.tz})
  --week <a>-<b>        with --hours, a member trains a to b days a week (${GYM_DEFAULTS.week.join('-')})
  --minutes <a>-<b>     with --hours, a visit lasts a to b minutes (${GYM_DEFAULTS.minutes.join('-')})
  --clock <time>        with --hours, the club's time at the start, an ISO time such as
                        2027-01-04T05:00:00+01:00 (now)
  --scale <f>           multiply the length of each generated workout and each pause by f (1);
                        0.02 makes a visit about a minute; with --hours, the club's clock runs
                        1/f times as fast, so 0.002 makes a day about 3 minutes
  --spread <s>          members start at random within this many seconds (${GYM_DEFAULTS.spreadSec})
  --club <c>            the club: /club/<c>/floor (${GYM_DEFAULTS.club})
  --home <dir>          members' homes go under it: <dir>/gym01/heart (${GYM_DEFAULTS.home})
  --seed <n>            the seed of every random choice (${GYM_DEFAULTS.seed})
  --strap-drops <n>     per member and hour: the strap goes out of reach for 2-20 s
  --x2-drops <n>        per member and hour: the member's X2 connection drops
  --rr <file>           a file of RR intervals in ms, one per line; repeat to play several in turn
  --over <user>         the member's heart rate climbs past its cap within about a minute; repeatable
  --nocontact <user@s>  the member's skin contact goes at second s of the run; repeatable
  --stop <user@s>       the member's strap stops at second s of the run; repeatable
  --leave <user@s>      the member ends the workout and leaves the floor at second s; repeatable
  --join <user@s>       the member starts the workout at second s, past the spread; repeatable
  --serve <port>        with --fake, serve the fake gateway to WebSocket clients on 127.0.0.1:<port>,
                        where the dev server's relay reaches it (X2HEART_GW=127.0.0.1:<port>)`

// The ms since the epoch of the ISO time S.
function ClockOf(s: string): number {
  const t = Date.parse(s)
  if (!Number.isFinite(t)) {
    throw new Error(`--clock ${s}: want an ISO time such as 2027-01-04T05:00:00+01:00`)
  }
  return t
}

// The options of a run: the gym's, the target, and the rest by name.
export function ParseOpts(argv: string[], defaults: Partial<GymOpts>, useEnv = true): { gym: Omit<GymOpts, 'link' | 'log'>; target: Target | null; values: Record<string, unknown> } {
  const { values } = parseArgs({
    args: argv,
    options: {
      initdir: { type: 'string' },
      gw: { type: 'string' },
      token: { type: 'string' },
      'token-file': { type: 'string' },
      env: { type: 'string' },
      fake: { type: 'boolean' },
      n: { type: 'string' },
      continuous: { type: 'boolean' },
      pool: { type: 'string' },
      hours: { type: 'string' },
      tz: { type: 'string' },
      week: { type: 'string' },
      minutes: { type: 'string' },
      clock: { type: 'string' },
      scale: { type: 'string' },
      sec: { type: 'string' },
      spread: { type: 'string' },
      club: { type: 'string' },
      home: { type: 'string' },
      seed: { type: 'string' },
      'strap-drops': { type: 'string' },
      'x2-drops': { type: 'string' },
      rr: { type: 'string', multiple: true },
      over: { type: 'string', multiple: true },
      nocontact: { type: 'string', multiple: true },
      stop: { type: 'string', multiple: true },
      leave: { type: 'string', multiple: true },
      join: { type: 'string', multiple: true },
      serve: { type: 'string' },
      keep: { type: 'boolean' },
      term: { type: 'string' },
      restart: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const d = { ...GYM_DEFAULTS, ...defaults }
  const num = (v: unknown, dflt: number) => (v === undefined ? dflt : Number(v))
  const at = (xs: unknown): [string, number][] =>
    ((xs as string[] | undefined) ?? []).map((x) => {
      const [u, s] = x.split('@')
      return [u, Number(s ?? 0)]
    })
  const gym = {
    n: num(values.n, d.n),
    sec: num(values.sec, d.sec),
    spreadSec: num(values.spread, d.spreadSec),
    club: (values.club as string | undefined) ?? d.club,
    home: (values.home as string | undefined) ?? d.home,
    seed: num(values.seed, d.seed),
    continuous: (values.continuous as boolean | undefined) ?? d.continuous,
    pool: num(values.pool, d.pool),
    scale: num(values.scale, d.scale),
    hours: values.hours === undefined ? d.hours : Range(values.hours as string, '--hours'),
    tz: (values.tz as string | undefined) ?? d.tz,
    week: values.week === undefined ? d.week : Range(values.week as string, '--week'),
    minutes: values.minutes === undefined ? d.minutes : Range(values.minutes as string, '--minutes'),
    clock: values.clock === undefined ? d.clock : ClockOf(values.clock as string),
    firstDropSec: d.firstDropSec,
    strapDropsPerHour: num(values['strap-drops'], d.strapDropsPerHour),
    x2DropsPerHour: num(values['x2-drops'], d.x2DropsPerHour),
    rr: (values.rr as string[] | undefined) ?? d.rr,
    over: (values.over as string[] | undefined) ?? d.over,
    nocontact: at(values.nocontact),
    stop: at(values.stop),
    leave: at(values.leave),
    join: at(values.join),
    empty: d.empty,
    expect: d.expect,
  }
  let target: Target | null = null
  if (values.fake) {
    target = { fake: new FakeGw() }
  } else if (values.gw) {
    const file = values['token-file'] as string | undefined
    const token = file === undefined ? (values.token as string | undefined) : readFileSync(file, 'utf-8').trim()
    target = { gw: values.gw as string, token, env: values.env as string | undefined }
  } else if (values.initdir || (useEnv && process.env.X2INITDIR)) {
    target = InstanceTarget((values.initdir as string | undefined) ?? process.env.X2INITDIR!)
  }
  return { gym, target, values }
}
