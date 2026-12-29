## x2heart: guidance for coding agents
<a href="#x2heart-guidance-for-coding-agents"></a>
This file guides an AI coding agent, such as Claude Code, Codex or Cursor, that
works in the x2heart repository.  The repository carries it at the top as
`AGENTS.md`, where agents look for it.

### What this repository is
<a href="#what-this-repository-is"></a>
x2heart is a heart-rate app for a fitness club on x2sdk.  Every member wears a
BLE chest strap, Polar H10 first; a PWA in the browser reads heart rate and RR
over Web Bluetooth and writes them to X2 streams.  The trainer screen shows
20-50 members live: heart rate, zone, alerts and strap state.  Userprocs in X2
compute zones, calories, heart-rate recovery, the workout summary, weekly load
(TRIMP), morning HRV and "show a doctor" flags; the member sees progress.  A
doctor or a test sets the max heart rate and the limits; the app keeps the
member in those zones and warns the trainer.  ECG is an addition.  The member
opens the streams to the club and the doctor and closes them again.

x2heart is no medical device: a "show a doctor" flag marks a stretch of RR
intervals to show a doctor, and makes no diagnosis.  The X2 server runs under
the PolyForm Noncommercial license, which allows personal use; a product sold
to clubs needs a commercial AlgoX2 license.  [docs/design.md](docs/design.md)
holds the design: streams, messages, userprocs, access, deployment and stages.

Run every command from the top directory.

### Where each part lives
<a href="#where-each-part-lives"></a>
NOTE: today the repository holds `README.md`, `AGENTS.md`, `docs/`, `pwa/`,
`proc/` (zones, calories, recovery, summary, trimp), `test/`, `deploy/` (the demo server alone) and `scripts/`;
the other directories come with later stages (docs/design.md, section 13).

| part                 | directory          | design.md section |
| -------------------- | ------------------ | ----------------- |
| PWA                  | `pwa/`             | 3                 |
| X2 TypeScript client | `pwa/lib_x2cli/`   | 3                 |
| X2 message codecs    | `pwa/gen/`         | 3                 |
| strap emulator       | `pwa/src/strap/`   | 2, 14             |
| strap emulator (Mac) | `pwa/emu/`         | 2                 |
| stream writer        | `pwa/src/`         | 6                 |
| gym simulator        | `pwa/sim/`         | 14                |
| trainer screen       | `pwa/src/trainer/` | 7, 10             |
| sensor page          | `pwa/src/sensor/`  | 2, 6, 10          |
| member's workouts    | `pwa/src/member/`  | 10                |
| PWA checks           | `pwa/check/`       | 14                |
| userproc             | `proc/<name>/`     | 7                 |
| account service      | `accounts/`        | 3, 9              |
| deployment           | `deploy/`          | 11                |
| demo deploy          | `scripts/`         | 11                |
| test                 | `test/`            | 14                |

- `pwa/`: TypeScript, React, Vite and pnpm; its layout follows
  `/home/ykarakul/x2/ts/samp_synth`.  `src/app.tsx` picks the page from the
  location hash: `#/trainer` (`src/pages/trainer.tsx`), `#/sensor`
  (`src/pages/sensor.tsx`) or `#/member` (`src/pages/member.tsx`); `src/x2.ts` runs the one X2 `Client` of the app,
  which dials the gateway at `/.well-known/x2` of the page's origin.
- `pwa/src/strap/`: the strap interface in the terms of Web Bluetooth
  (`strap.ts`), the parser of Heart Rate Measurement and Battery Level into
  records (`parse.ts`), the emulated Polar H10 (`emu.ts`), the beat sources
  it plays: a recording or a generated workout (`beats.ts`), and the live
  transport over the browser's Web Bluetooth (`webbt.ts`).  The sensor page
  and the gym simulator share the parser; the live strap replaces only the
  transport.  The modules import with `.ts` extensions so
  node runs them with no build.
- `pwa/emu/`: `x2heart-emu`, the strap emulator for a Mac: it plays the
  emulated Polar H10 on the real clock and serves its bytes over real
  Bluetooth as a peripheral ("Polar H10 EMU01": Heart Rate 0x180D with 0x2A37
  and 0x2A38, Battery 0x180F with 0x2A19), for `#/sensor` on a phone.
  `serve.ts` maps the strap onto the GATT services, `bleno.ts` is the radio
  through `@stoprocent/bleno` (a universal darwin binary, so no compiler),
  `actes.ts` fetches and reads the ACTES recordings, `main.ts` takes the
  options and keys, and `pack.sh` builds the npm tarball.
- `pwa/src/x2log.ts` and `pwa/src/feed.ts`: the writer the sensor page and
  the gym simulator share.  `AppendLog` holds the records of one stream in an
  outbox until a sync or a reopen shows the stream holds them, and sends again
  from the eof after a reopen; `MemberFeed` turns the parser's records into
  the `hr`, `sensor` and `session` records.
- `pwa/sim/`: the gym simulator (`gym.ts`), one X2 client and one emulated
  strap per member, with the drops of the strap link and of the X2 connection;
  `club.ts` plans the week of a club: who trains on which day and when;
  `check.ts` is `pnpm sim:check`; `fakegw.ts` is a gateway in the process that
  holds streams in memory, for a run with no cluster, and `fakews.ts` serves it
  on a WebSocket port the browser's client dials.  It runs under tsx,
  since `lib_x2cli` imports without `.ts` extensions.
- `pwa/src/trainer/`: the trainer screen's model: `floor.ts` follows
  `/club/<c>/floor` and the streams of each member on the floor, under the
  gateway's bound of 256 fetches a session (docs/design.md, section 10), `tile.ts`
  computes the percent of the max heart rate, the zone, the alert and the
  sensor state of a tile, and `settings.ts` holds the screen's settings and
  their defaults.  `src/pages/trainer.tsx` draws the tiles.
- `pwa/src/sensor/`: the sensor page's model: `workout.ts` holds the strap
  connected, writes its records through `MemberFeed` and marks the member in
  and out on `/club/<c>/floor`; `login.ts` stores the user and token of a
  login link `#/sensor?user=<u>&token=<t>`.  `src/pages/sensor.tsx` draws
  the page and its charts.  iOS Safari has no Web Bluetooth, so an iPhone
  opens the page in the Bluefy browser, over HTTPS.
- `pwa/src/member/`: the member page's model: `follow.ts` reads a stream of
  the member's home from its last records on, then live; `summary.ts` parses
  the records of `/home/<u>/heart/summary`; `progress.ts` parses `load` and
  computes the weekly load, the workouts per week and the recovery medians.
  `src/pages/member.tsx` draws `#/member?user=<u>`, the list of workouts and
  the chosen one, and `src/pages/progress.tsx` its view `&view=progress`: the
  weekly load and the heart-rate recovery of the last 90 days.
- `pwa/check/`: checks that drive the PWA in headless Chrome through
  playwright-core; `trainer.ts` is `pnpm check:trainer`, `sensor.ts` is
  `pnpm check:sensor`, `member.ts` is `pnpm check:member`, and `fakebt.ts` is the fake `navigator.bluetooth`
  with an emulated Polar H10 that `sensor.ts` loads into the page.
- `pwa/lib_x2cli/`: a copy of `ts/lib_x2cli` from x2sdk 0.2.1 (`pwa/X2SDK_VERSION`).
- `pwa/gen/`: a copy of the `ts/gen` codecs of x2sdk 0.2.1 that `lib_x2cli` imports.
- `proc/<name>/`: one C++ userproc each: `zones`, `calories`, `recovery`,
  `summary` and `trimp` today, then `hrv`, `irregular`.  Each is an OpenACR
  target of the x2sdk tree: `<name>.ssim` holds the acr rows it adds,
  `<name>.h` its header, the `.cpp` and other `.h` files its sources, which go
  to `cpp/<name>/` of the tree, and `<name>-run` the command its userproc
  runs.  `proc/zones/rule.cpp` holds the rules apart from X2, so a test
  compiles them alone; `zones.cpp` reads and writes the streams through
  `lib_x2cli`'s checkpoint sequence; `zones-run` lists the streams of the
  members of its shard and starts `zones` over them.  `calories`, `recovery`, `summary` and `trimp` follow the same
  layout and share the JSON code of `proc/lib/`, which `build-proc.sh` copies
  next to their sources.  `proc/lib/shard.h` and `proc/lib/shard.sh` give
  each member its shard, in C++ and in bash.
- `accounts/`: a small HTTP service that creates the X2 users and the club
  roles and issues tokens.
- `deploy/`: today the demo server: `heart.Caddyfile`, the Caddy site block
  of the PWA, and `x2heart-gym.service`, the unit of the gym's club;
  `scripts/deploy-demo.sh` puts them on the server.  Docker compose, nginx
  with the PWA static files and TLS come later.
- `test/<name>/`: the checks of a userproc: `rule_test.cpp`, its rules with no
  X2; `ref.cpp`, the output of a run that never stopped; the input phases;
  `check.sh`, which runs them and a throwaway X2 on the demo server.  The
  checks of calories, recovery, summary and trimp run through `test/proc-check.sh <name>`.

### Building
<a href="#building"></a>
Build the PWA in `pwa/`:

```
cd pwa && pnpm install && pnpm build && pnpm typecheck
```

`pnpm test:strap` in `pwa/` checks the strap emulator and the parser under
`node --test`.

`node emu/main.ts --dry` in `pwa/` runs the Mac's strap emulator with no
Bluetooth and prints each notification, its bytes and what they say;
`--source gen:<seed>` plays a generated workout (the default, `gen:1`), and
`--source actes:<1-18>` an ACTES cycle-ergometer test, which it fetches from
PhysioNet once into `~/Library/Caches/x2heart-emu` (`~/.cache/x2heart-emu`
off macOS), out of git; `--help` lists the options and keys.  `pnpm test:emu`
checks that the bytes it notifies parse into the source's RR, heart rate and
contact, and its ACTES reader.  `pnpm build:emu` builds
`pwa/dist-emu/x2heart-emu.tgz`, the npm package `x2heart-emu`: an esbuild
bundle that installs `@stoprocent/bleno`; the tarball holds no time, so an
unchanged build gives the same bytes.  Raise the version in
`pwa/emu/package.json` with each change.  Assumption: npx keeps the package it
installed under one name and version, and installs again for a new version.

`pnpm sim` in `pwa/` plays 40 members into the instance `X2INITDIR` names
(`--initdir`, or `--gw <host:port|url> --token <t>`) until every workout ends;
`--help` lists the options.  `--continuous` keeps `--n` members on the floor
until SIGTERM or SIGINT: a member whose workout ends leaves, and 1-5 minutes
later another member of a pool of `--pool` (2 × `--n`) arrives with a new
workout; `--scale 0.02` shortens each workout and pause to about a minute.  A
stop signal ends every workout on the floor and marks each member out, and a
continuous gym starts by marking out the members a crashed gym left in, so the
trainer screen keeps no member of a stopped gym.  `--hours 6-23` plays a club
instead, which the demo runs: open those hours of `--tz` (Europe/Berlin), a
pool of members `m001`... (about 19 × `--n`) who each train 2-5 days a week
(`--week`) for 30-80 minutes (`--minutes`), a visit the day after a visit
easy, and a floor that follows an hourly target up to about `--n` at the
evening peak and stays empty at night; `--scale` runs the club's clock 1/scale
times as fast from `--clock`.  The plan is a function of the seed and the
calendar, so a restarted club plays the same visits, and the club creates every
member's streams before its first visit.  A visit's session takes its name from
the planned arrival; a stop marks each member out and leaves the sessions open,
and a restarted club goes on with each visit in progress under its open session,
so a restart gives a visit one session and one summary (a club that stays down
leaves summary to close them by its 30-minute timeout).  `pnpm sim:check --fake --hours 6-23
--n 10 --scale 0.002 --clock 2027-01-04T05:30:00+01:00 --sec 150` (about 3
minutes) checks that the floor stays empty while the club is closed, follows
the day's plan within 20 % and the plan of 28 days follows the hourly target
within 15 %, that the gym plays every planned visit, and that the plan gives
each member 2-5 visits a week; `--restart 90` stops that gym at second 90 and
starts a second from the club's clock there, and also checks that no member
stays on the floor between them, that the second goes on with the visits in
progress, and that each visit gets one session.  `pnpm sim:check --fake
--continuous --n 5 --pool 10 --sec 300 --scale 0.02` also checks that each
member who leaves gets a successor, that the floor holds about 5 members, and
that two visits of one member play different workouts; `--term <s>` ends that
run by SIGTERM at second s.  `pnpm sim:check` starts a local cluster with
`bin/x2sup -temp -daemon` of `X2ROOT` (default `../../x2` from `pwa/`), plays
40 members for 3 minutes with strap and X2 drops (the first member to start
drops each kind once within 7 s, so `--sec 30` sees both), and checks that every stream
holds each record once, in order; `--fake` runs it on the gateway in the
process, where no cluster starts.  Recordings for `--rr` go in `pwa/sim/rr/`,
which git ignores.  `pnpm sim --fake --serve <port>` serves the fake gateway
on `127.0.0.1:<port>` for `X2HEART_GW`, so `pnpm dev` shows the gym with no
cluster.

`pnpm check:trainer` in `pwa/` starts a local cluster (or takes `--initdir`,
`--gw` or `--fake`), the dev server on port 5191 and the gym, opens
`#/trainer` in `/usr/bin/google-chrome` headless, and checks the tiles: one
per member, members who join a full floor at 25 s (`--join user@s`) showing a
heart rate within 10 s, a member who leaves, no skin contact, a silent strap,
an alert above a limit, a heart rate on every other tile, and each zone.  The
gym creates each member's `zones` and `alerts` empty, as the userprocs' runs
do, and the fake gateway refuses a connection more than 256 fetches that
follow a tail, as the 0.2.1 gateway does, so the check fails when the page
holds too many reads.

`pnpm check:sensor --fake` in `pwa/` (or `--initdir`, or `--gw` with a member's
`--token`, never root's, since the page holds it) starts the dev server on port
5192, opens `#/sensor` through a login link in headless Chrome with an emulated
Polar H10 behind a fake `navigator.bluetooth`, connects, drops the link from the
page and from the strap, ends the workout, and checks that `hr`, `sensor` and
`session` hold each record the page queued once, in order, and that the trainer
screen showed the member's tile while the workout ran.  `--user` names the
member (`phone01`).

`pnpm check:member --fake` in `pwa/` (or `--initdir`, or `--gw` with no token,
an anonymous login) writes hand-made `summary` records of `--user`
(`member01`) over 14 weeks, each with its `load` record, into the fake
gateway, starts the dev server on port 5193, opens `#/member?user=<u>` in
headless Chrome, checks that the list and the detail of each workout show its
values and the reason of each null value, appends a workout and checks that
it shows with no reload.  It then opens the Progress view and checks the
weekly load of each of the last 90 days, the workouts of each 7 days, and the
drops with their medians and counts of 30 and 90 days, and that a workout
appended there shows with no reload.  With `--gw` it writes nothing: it reads
the member's last 50 `summary` records and its last 1000 `summary` and `load`
records, checks that both views show them, and prints the member's weekly
load.

The demo X2 runs these checks with no local cluster: the x2sdk 0.2.1 instance
of x2-tix on the human's Hetzner server, environment `dev1`, whose root token
the shell keeps in `/tmp/x2heart-hetzner.token`, out of git:

```
cd pwa
DEMO="--gw wss://2-29-187-39.sslip.io/.well-known/x2 --token $(cat /tmp/x2heart-hetzner.token) --env dev1"
pnpm sim:check $DEMO --n 5 --sec 30
pnpm check:trainer $DEMO --club chk --home /home/chk
pnpm check:sensor --gw wss://2-29-187-39.sslip.io/.well-known/x2 --env dev1 \
    --user iphone01 --token $(cat /tmp/x2heart-iphone.token)
pnpm check:member --gw wss://2-29-187-39.sslip.io/.well-known/x2 --env dev1 --user gym12
```

`check:sensor` logs in as the member `iphone01`, whose token
`scripts/demo-member.sh` keeps in `/tmp/x2heart-iphone.token` (section
Deploying the demo).

WARNING: the checks write `/club/sim/floor` and the members' homes under
`/home` into the instance the live x2-tix uses, and the streams stay there
across runs and restarts.  The gym's club writes `m001`-`m559` of
`/club/sim` there all day, and `gym01`-`gym80` hold the history of an earlier gym, so `check:trainer` takes `--club chk --home
/home/chk` (`path /home/chk -create -t:dir -p` once), where its `gym01`-`gym40`
write no stream the live gym writes, and zones, which reads `/home/<u>/heart`
alone, leaves them to the page's own computation.  pnpm echoes the command line, token included, so
keep that output out of logs and commits.

TODO: check whether a local cluster of the x2 checkout (4c412a8f80, an X2
newer than 0.2.1) accepts the 0.2.1 client; until then a local cluster may
refuse its login.

`pnpm dev` in `pwa/` serves the PWA at http://127.0.0.1:5190 (`X2HEART_PORT`)
and relays `/.well-known/x2` to the X2 gateway: `X2HEART_GW=host:port`
or a `ws://`, `wss://`, `http://` or `https://` URL (`wss://` relays to
`https://`), or the first http gateway that `bin/x2cfg -p` prints in the x2 checkout (`X2ROOT`,
default `../../x2` from `pwa/`) for the instance `X2INITDIR` names.

A userproc builds and runs in the x2sdk image that `pwa/X2SDK_VERSION` pins,
the image the demo X2 runs, since lt2 starts no cluster (a sandbox has no
`/dev/shm`, and rootless podman fails in it):

```
scripts/build-proc.sh zones      # X2HOST=root@2.29.187.39 by default
test/zones/check.sh              # --no-build reuses the last build
test/calories/check.sh           # test/proc-check.sh calories
test/recovery/check.sh           # test/proc-check.sh recovery
test/summary/check.sh            # test/proc-check.sh summary
test/trimp/check.sh              # test/proc-check.sh trimp
```

`scripts/build-proc.sh <name>` copies `proc/<name>/` to the demo server and
builds it in a throwaway container of the image (`podman run --rm`): `acr
-merge` takes the rows, `amc` generates the code, and `abt -target:<name>`
compiles, about 2 minutes.  It leaves the binary, `<name>-run` and `shard.sh` in
`/var/lib/x2heart/proc/<name>/` on the server, and never touches the container
`x2` or its volume `x2temp`.  `test/zones/check.sh` runs `rule_test.cpp` here
with g++, then, in another throwaway container of the image, starts a one-node
X2 (`x2sup -temp`), runs zones as a userproc over three members, stops it,
writes more input, starts it again, brings in a fourth member by a floor mark,
then adds 750 members and splits zones into 4 shards, which moves m1-m3 to
other shards, and checks that each `zones` and `alerts` stream holds the
records of a run that never stopped (`ref.cpp`), each once, that zones resumed
from its checkpoint, and that no checkpoint was dropped; it also checks that
`shard.sh` and `shard.h` put 1,836 names in the same shards.  `test/proc-check.sh <name>` runs the same sequence for calories,
recovery, summary and trimp, whose phase files create the streams they name; each
takes about 2 minutes with the build.  summary's phase files hold `session`,
`zones`, `calories` and `recovery` records written by hand, and its check
finds the resume on m1's `zones` (`PROC_CHECK_RESUME=zones`).  trimp's phase
files hold `summary` records, and its check reads the members' `load`
(`PROC_CHECK_OUT=load`).

The userproc command, in an instance that holds the binary at `<dir>`
(calories, recovery, summary and trimp alike):

```
userproc zones -create -t:native-api -maxrestart:<n> \
    -cmd:'<dir>/zones-run -floor:/club/sim/floor -since:<ms>'
```

zones runs as 4 shards: the command above with `-shard:0/4`, and the userprocs
`zones_1` to `zones_3`, each with `-shard:<i>/4 -cut:/cut/zones_<i>
-snap:/userproc/zones_<i>/state -anchor:/userproc/zones_<i>/anchor` and the
same `-since`; `-shard` defaults to `0/1`, every member.

- `-since:<ms>` makes zones fold the history below that time into its state
  and write nothing for it: on the demo X2 the members' `hr` holds about 20
  million records, and a first start with no `-since` writes as many `zones`
  records.
- Each new member on the floor costs one restart of the `-maxrestart`
  budget of its shard, which time never returns, so give it room.
- `-cut` (`/cut/zones`), `-snap` (`/userproc/zones/state`), `-anchor`
  (`/userproc/zones/anchor`) and `-ckpt_every` (10000 inputs) have
  defaults; `zones -h` lists the options.
- `calories-run` and `recovery-run` also make a member's missing `limits`
  and `profile`, so a member whose profile comes later is read with no
  restart.  `summary-run` takes the members with a `session` or `zones`
  stream and makes their missing `calories`, `recovery` and `summary`.
  `trimp-run` takes those members and those with a `summary` stream, and makes
  their missing `summary` and `load`.
- summary writes a workout's record 2 minutes after its session ends, by the
  latest time any input names, once the member's `zones` reached the end, or
  30 minutes after its last record when the session never ends; a workout
  that began before `-since` gets none (docs/design.md, section 7).
- trimp writes a `load` record for each summary with a TRIMP: the sum of the
  workout's UTC day and of the 7 days that end on it.  A workout that ended
  before `-since` writes none and counts in the sums.

### Rules
<a href="#rules"></a>
- The streams and messages are those of docs/design.md, sections 4 and 5.  To
  change one, edit design.md first.
- The app never decides which loads a member may do: a doctor or a test sets
  the max heart rate and the limits, and the app warns the trainer when a
  member leaves them.
- The PWA writes `hr`, `sensor`, `session` and `ecg` in append mode, with no
  record lost or duplicated (docs/design.md, section 6).
- Every record a userproc writes carries `src`, which names the algorithm
  version (`zones-v1`, `calories-keytel-v1`, `recovery-v1`, `summary-v1`,
  `trimp-edwards-v1`).
- Every userproc keeps a checkpoint and resumes from it after a restart.
- A threshold is a member setting with a safe default.
- No text of the app promises a diagnosis.
- Keep real recordings of members and tokens out of git.

### Deploying the demo
<a href="#deploying-the-demo"></a>
The demo runs on the Hetzner server of the demo X2, next to x2-tix and in its
manner: Caddy serves `pwa/dist` from `/srv/x2heart` at
https://heart.2-29-187-39.sslip.io and relays `/.well-known/x2*` to the X2
console relay on `127.0.0.1:3000`; the systemd unit `x2heart-gym` runs
`pnpm build:gym` (`pwa/dist-gym/gym.mjs`, an esbuild bundle of `pwa/sim/main.ts`)
in podman on `node:24-slim` with `--hours 6-23 --tz Europe/Berlin --n 30`: a
club open 06:00-23:00 Berlin time, whose 559 members `m001`-`m559` train 2-5
days a week, about 25 on the floor at the morning peak and 29 at the evening
peak, about 10 at midday, none at night; `Restart=always` starts the gym again after a crash,
and the new gym goes on with the visits in progress under their sessions.  A stop marks every
member on the floor out within the 30 s that `podman stop` gives it.  The trainer screen is
https://heart.2-29-187-39.sslip.io/#/trainer?club=sim, and
`#/member?user=m<NNN>` shows a club member's workouts, and
`&view=progress` the member's weekly load and recovery (`gym<NN>` those of
the earlier gym, which trained about 16 times a day); the pages log in with
no token, since the demo X2 lets an anonymous login read `/club/sim` and the
members' homes.

```
scripts/deploy-demo.sh                     # X2HOST=root@2.29.187.39 by default
ssh root@2.29.187.39 systemctl disable --now x2heart-gym   # stop the gym
ssh root@2.29.187.39 systemctl enable --now x2heart-gym    # start it again
ssh root@2.29.187.39 journalctl -u x2heart-gym -o cat -n 20
```

The script builds and checks the PWA, rsyncs the page, copies root's token out
of the X2 container once to `/etc/x2heart/token` (mode 600), keeps the heart
block between its `# x2heart begin` and `# x2heart end` markers at the end of
`/etc/caddy/Caddyfile`, and restarts the gym only when its bundle or unit
changed.  It copies every file as root:root with modes 644 and 755 by content
(`rsync --checksum`), so a file of unchanged content keeps its time, and it
runs `systemctl daemon-reload` when the unit changed or systemd reports
NeedDaemonReload.  A second run reloads and restarts nothing.

The script also runs the userprocs zones, calories, recovery, summary and trimp in the demo
X2, each the same way.  It builds `<name>` with `scripts/build-proc.sh` only
when a hash of `proc/<name>/` (with the files of `proc/lib/` the target lists,
and `shard.sh` with `shard.h`) and
`pwa/X2SDK_VERSION` differs from `/var/lib/x2heart/proc/<name>/src.sha` on the
server.  It copies `<name>`, `<name>-run` and `shard.sh` into the volume `x2temp`, which
the container x2 mounts at `/x2sdk/temp`, as `/x2sdk/temp/x2heart/<name>/`, so
they outlive the container that x2-tix makes again.  The first run creates the
userproc with `-maxrestart:1000` and `-since:` that moment (kept in
`/var/lib/x2heart/proc/<name>/since`); a later run restarts it only when a
file or the command changed, and starts it when no process of it runs.
`shards` in the script sets the processes of each userproc (zones 4, the
others 1): shard i is the userproc `<name>_<i>`, created with the `-since` of
`<name>`.  A member that a change of `shards` moves replays its history in its
new shard: on 2026-12-29 zones_1 to zones_3 each replayed about 10.6
million inputs, a quarter of the demo's history, in about 55 minutes at once
(x2txn's reads bound them), the tiles of their members fell back to the page's
own computation meanwhile, and every club member's `zones` then held exactly
one record per `hr` record.

```
x2() { ssh root@2.29.187.39 'podman exec -i x2 bash -c "cd /x2sdk && x2cli -r"'; }
echo 'userproc zones' | x2            # state, pid, n_restart of 1000
echo 'userproc zones%' | x2           # with zones_1, zones_2 and zones_3
echo 'userproc zones -stop' | x2      # stop it; the screen computes the zones itself
echo 'userproc zones -start' | x2     # start it again, from its checkpoint
echo 'userproc calories' | x2         # and recovery, summary and trimp, alike
```

- The restart budget (of each userproc): a member whose streams `zones-run`
  did not list ends zones at the member's first floor mark, and the restart lists the member, so
  each brand-new member costs one of the 1000 restarts, and so does each crash.
  The club creates the streams of its whole pool at its start, and
  `scripts/deploy-demo.sh` restarts each userproc when `/home` holds members
  its last start did not list, so the club's members and iphone01 cost none.
  WARNING: a userproc process's checkpoint names every input it reads, about
  24 bytes each, in one shared-memory message of at most 65,600 bytes, so a
  process reads about 2,700 inputs at most (`-shmkb` leaves that bound alone).
  With more, lib_x2cli logs `shm_drop ... message larger than the ring`, the
  checkpoint is rejected ("Future seqno"), and the process exits at its first
  checkpoint and restarts until the budget is spent; each restart writes
  `/sys/cmd` and `/sys/req`, and 212 restarts grew `/sys/txn/part-0` 1.6 GB in
  45 minutes on 2026-12-29.  Inputs per member and members per process:

  | userproc | inputs per member                     | members per process |
  | -------- | ------------------------------------- | ------------------- |
  | zones    | 4: hr, sensor, limits, profile        | about 680           |
  | calories | 2: hr, profile                        | about 1,360         |
  | recovery | 3: hr, limits, profile                | about 910           |
  | summary  | 4: session, zones, calories, recovery | about 680           |
  | trimp    | 1: summary                            | about 2,700         |

  zones runs 4 shards, about 2,700 members; the others run one process each.
  `/home` holds 640 members (`gym01`-`gym80`, `iphone01`, the club's 559), so
  summary sets the room: raise the club's `--n` or add members only after
  summary, and recovery past about 910, run in shards too.  The
  userprocs' output goes to `/x2sdk/temp/x2sup-0/dev1.x2sup-0-0.log` in the
  container x2.  A spent budget
  leaves a zones shard down: `userproc zones` shows `n_restart` 1,000 and no pid, X2
  raises `proc_offline`, the `zones` streams of the shard's members stop growing, and
  their tiles fall back to the page's own computation (`data-src="page"`).
  `-start`, or the next run of `scripts/deploy-demo.sh`, restores the budget.
- The first start folded the 19 million `hr` records of the demo's history into
  the state in about 10 minutes and wrote nothing for them; the screen computed
  the tiles itself meanwhile.  A restart resumes from the last checkpoint (one
  per 10000 inputs, about 4 minutes of the live gym, about 490 records of the
  state stream `/userproc/zones/state`) and catches up within seconds.
- zones holds about 15-20 MB of memory (RSS).

The script also publishes the strap emulator at
https://heart.2-29-187-39.sslip.io/emu/x2heart-emu.tgz.  A Mac with Node 20 or
newer, and no checkout or compiler, runs it with:

```
npx -y --package=https://heart.2-29-187-39.sslip.io/emu/x2heart-emu.tgz x2heart-emu --source actes:3
```

macOS asks once to allow the terminal app Bluetooth (System Settings > Privacy
& Security > Bluetooth).  Keys: `d` drops the link for 8 s, `c` takes the skin
contact off or gives it back, `q` quits.  CoreBluetooth gives a peripheral no
call that drops a link, so `d` stops advertising and silences the strap while
the phone stays connected; turn the Mac's Bluetooth off to drop the link.

`scripts/demo-member.sh` makes the member a phone logs in as, `iphone01` by
default, on the demo X2: the role `club-sim-member` with w on
`/club/sim/floor`, the user in it, and `/home/iphone01/heart` with its streams
and r for all, since the trainer screen logs in with no token.  It runs x2cli
as root inside the container x2, where root's token stays, and writes the
user's token to `/tmp/x2heart-iphone.token` (mode 600) and never to the
terminal; with the user there and the file gone, it mints a new token.  A
second run changes nothing.  The phone opens the login link
`https://heart.2-29-187-39.sslip.io/#/sensor?club=sim&user=iphone01&token=<t>`
once; the page keeps the token and drops it from the address bar.  Encode the
token for the query (`new URLSearchParams({club, user, token})`), since a `+`
of a token reads as a space there.  An iPhone
opens it in Bluefy, since iOS Safari has no Web Bluetooth.

- WARNING: the scripts/setup.sh of x2-tix rewrites `/etc/caddy/Caddyfile`
  whole and drops the heart block; run `scripts/deploy-demo.sh` again after it.
  The script reloads Caddy and never restarts it, since x2-tix serves through it.
- WARNING: the gym logs in as root, whose token the unit mounts read-only and
  passes by `--token-file`, off the command lines that pnpm and systemd echo.
  Never put the root token into the browser.
- WARNING: the gym writes all day into the instance that the live x2-tix uses,
  and X2 keeps every record: both partitions of the demo X2 have no retention
  (`part`: retmb 0, retsec 0).  `/sys/txn/part-1` holds every user stream,
  x2-tix's `/public/tix` beside the gym's, so a retention there would age out
  x2-tix too.  A record costs about 600 bytes of disk whatever its payload,
  and each member on the floor writes about one `hr` and one `zones` record a
  second, 3-5 MB an hour.  Measured 2026-12-29: with 40 members on the
  floor and the 5 userprocs, `/sys/txn/part-1` grew 4.7 GB a day and
  `/sys/txn/part-0` (the `/sys` streams) 0.26 GB a day; the volume `x2temp`
  held 46 GB, and the disk 98 GB free.  The club (`--hours 6-23 --n 30`) makes
  about 265 member-hours a day, 11 members on the floor on average over 24
  hours.  Measured 2026-12-29 11:01-12:02 UTC, with 12 members on the floor on
  average and the 5 userprocs: `/sys/txn/part-1` grew 32 MB, about 2.8 MB a
  member-hour, `/sys/txn/part-0` 10 MB, and the disk 43 MB, so about 1 GB a
  day; the 96 GB free last about 3 months, to about April 2027.  Outside `x2temp`
  nothing grows: journald stays under its default cap.  Lower the members with
  `--n` in the unit, or stop the gym.
  Measure with:

  ```
  ssh root@2.29.187.39 'du -sb /var/lib/containers/storage/volumes/x2temp/_data/x2sup-0/storage/*/*/sys/txn/*; df -h /'
  echo 'part' | x2
  ```

### Copies
<a href="#copies"></a>
These files are copies, and the next copy overwrites a change made here, so
edit the source in x2sdk, copy it again, and name the source image or commit
in the commit message:

| copy             | source                        |
| ---------------- | ----------------------------- |
| `pwa/lib_x2cli/` | `ts/lib_x2cli` of x2sdk 0.2.1 |
| `pwa/gen/`       | `ts/gen` of x2sdk 0.2.1       |

`pwa/X2SDK_VERSION` names the image, its digest and the protocol: the image
`ghcr.io/algox2/x2sdk:0.2.1` that the demo X2 runs.  The X2 server checks the
client's revision at login: the 0.2.1 server refuses the newer client of x2
bc1fd08311 with Bad_signature, so the copy follows the server the PWA dials.

### Documentation
<a href="#documentation"></a>
The docs are markdown under `docs/`, in English.  [README.md](README.md) is the
map of the repository.  Change [docs/design.md](docs/design.md) in the same
commit as the streams, messages, userprocs or access it describes.
