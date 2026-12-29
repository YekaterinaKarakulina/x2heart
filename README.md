# x2heart

A heart-rate app for a fitness club on x2sdk: every member wears a BLE chest strap (Polar
H10 first), heart rate and RR go to X2 streams, the trainer screen shows 20-50 members live,
userprocs compute zones, calories, recovery, weekly load and morning HRV, the member sees
progress, and a doctor sets the limits.  The app keeps a member in the zones a doctor or a
test set, and never decides which loads the member may do.  ECG is an addition.  x2heart is
no medical device.

- [docs/design.md](docs/design.md): the design: streams, messages, userprocs, access, stages.
- [pwa/](pwa/): the PWA on React and Vite: the trainer screen, the sensor page and the
  member's workout summary and progress (`#/member`, pwa/src/member/, `pnpm check:member`), the X2
  client (pwa/lib_x2cli/ and pwa/gen/, copies from x2sdk 0.2.1, pwa/X2SDK_VERSION), the strap
  emulator (pwa/src/strap/) and the lossless stream writer (pwa/src/x2log.ts,
  pwa/src/feed.ts).
- [pwa/emu/](pwa/emu/): `x2heart-emu`, a Polar H10 emulator for a Mac that a phone's
  `#/sensor` reaches over real Bluetooth; it plays a generated workout or an ACTES
  recording, and the demo serves it for npx.
- [pwa/sim/](pwa/sim/): the gym simulator: `pnpm sim` plays 40 members into X2, in one wave
  or continuously (`--continuous`), and
  `pnpm sim:check` checks that each record arrives once through strap and network drops.
- [pwa/src/trainer/](pwa/src/trainer/): the trainer screen: tiles of the members on the
  floor, zone, an alert above the cap, strap state; `pnpm check:trainer` (pwa/check/) checks
  it in headless Chrome while the simulator plays.  Both checks also run on the demo X2
  (x2sdk 0.2.1 on the Hetzner server that runs x2-tix):
  `--gw wss://2-29-187-39.sslip.io/.well-known/x2`, see AGENTS.md.
- [deploy/](deploy/) and [scripts/deploy-demo.sh](scripts/deploy-demo.sh): the demo on the
  Hetzner server next to x2-tix: https://heart.2-29-187-39.sslip.io/#/trainer?club=sim shows
  the trainer screen, https://heart.2-29-187-39.sslip.io/#/member?user=gym12 the workouts of
  one gym member, and the unit x2heart-gym plays the gym simulator into the demo X2 with
  no end; [scripts/demo-member.sh](scripts/demo-member.sh) makes the member `iphone01` whose
  phone runs `#/sensor` against the strap emulator.
- [proc/zones/](proc/zones/): the zones userproc in C++: each member's zone and alerts from
  `hr`, `sensor`, `limits` and `profile`, with a checkpoint; [scripts/build-proc.sh](scripts/build-proc.sh)
  builds it in the pinned x2sdk image on the demo server, and [test/zones/](test/zones/)
  checks it there in a throwaway X2 with a stop, a restart and a split into shards.  The
  demo X2 runs it as 4 processes, each over a shard of the members
  ([proc/lib/shard.h](proc/lib/shard.h)), and the trainer screen shows the zones and alerts
  it writes.
- [proc/calories/](proc/calories/) and [proc/recovery/](proc/recovery/): the calories
  userproc (Keytel's energy from heart rate, weight, age and sex, once a minute) and the
  recovery userproc (the heart-rate drop in the minute after each stretch in zone 4 or 5),
  built and run as zones is; they share the JSON code of [proc/lib/](proc/lib/), and
  [test/proc-check.sh](test/proc-check.sh) checks each (`test/calories/check.sh`,
  `test/recovery/check.sh`).
- [proc/summary/](proc/summary/): the summary userproc: one record per workout, 2 minutes
  after its session ends or 30 minutes after a stopped strap's last record, with the
  seconds in each zone, average and max heart rate, kcal, Edwards TRIMP and the drop of
  the last recovery, from `session`, `zones`, `calories` and `recovery`; checked by
  `test/summary/check.sh`.
- [proc/trimp/](proc/trimp/): the trimp userproc: after each workout's summary, a `load`
  record with the TRIMP of the workout's UTC day and of the 7 days that end on it; checked
  by `test/trimp/check.sh`.
- [AGENTS.md](AGENTS.md): rules for AI agents: where each part lives, building, rules.
