# x2heart: design

x2heart is a heart-rate app for a fitness club.  Every member wears a BLE chest strap; heart
rate and RR intervals go to X2 streams; the trainer screen shows 20-50 members live: heart
rate, zone, alerts and the strap state.  Userprocs in the cluster compute zones, calories,
heart-rate recovery, the workout summary, weekly load (TRIMP) and morning HRV, and the member
sees progress.  ECG is an addition.  The name is a working name.

The app keeps a member in the zones a doctor or a test set and warns the trainer when the
member leaves them.  The doctor, the trainer and the member decide which loads the member may
do.

NOTE: x2heart is no medical device and makes no diagnosis.  A "show a doctor" flag marks a
stretch of RR intervals worth showing a doctor and names no disease.  The X2 server runs
under the PolyForm Noncommercial license, which allows personal use; selling to clubs needs a
commercial AlgoX2 license (section 15).

## 1. Scenarios and roles

| who     | does                                                                             |
|---------|----------------------------------------------------------------------------------|
| club    | hands out straps, adds trainers, shows the floor screen                          |
| trainer | sees 20-50 members on the floor live, gets alerts                                |
| member  | fills in PAR-Q+, trains with a strap, measures HRV in the morning, sees progress |
| member  | opens their streams to the club and the doctor, and closes them                  |
| doctor  | sets the max heart rate and the limits, reads reports and "show a doctor" flags  |

Several readers read one stream: a member's heart rate goes to the floor screen, the member's
phone, the trainer and the doctor's report with no copies.

The roles, by the base of the app:

| role            | performed by             | does                                                          |
|-----------------|--------------------------|---------------------------------------------------------------|
| screening       | the PAR-Q+ questionnaire | a standard survey before training; on a "yes", see a doctor   |
| limits          | a doctor or a test       | the max heart rate and limits: "cap 140", "no intervals"      |
| zone keeping    | x2heart                  | keeps the member in their zones, warns the trainer            |
| measurement     | x2heart                  | heart-rate recovery, morning HRV, progress                    |
| "show a doctor" | x2heart                  | flags an irregular rhythm during a workout, with no diagnosis |
| load decision   | doctor, trainer, member  | x2heart does not take this decision                           |

Differences from Myzone, Polar Club and OTbeat:

- Recovery and HRV between workouts: morning HRV and heart-rate recovery after a load show
  how the member copes with the weekly load.
- Limits from a doctor: the doctor writes limits into the member's stream, and the trainer
  sees them on the tile.
- Recompute of history: the X2 log keeps the raw heart rate and RR, so a new version of a
  userproc recomputes the member's whole history.

## 2. Sensors

| sensor                                  | signal                                     | stage        |
|-----------------------------------------|--------------------------------------------|--------------|
| BLE chest strap with Heart Rate Service | heart rate, RR, skin contact, battery      | 1            |
| Polar H10                               | the same; ECG at 130 Hz over Polar PMD     | 1; ECG later |
| Polar H10 emulator                      | bytes of the same BLE notifications, drops | 1            |
| Polar H10 emulator on a Mac (BLE)       | the same, over the air                     | 1            |

- Heart rate, RR and skin contact come in the Heart Rate Measurement notification (0x2A37),
  battery in Battery Level (0x2A19).  Polar H10 comes first.
- The emulator sends the bytes of the same notifications; the RR of a recorded workout or a
  workout generator feeds it.  The emulator and the live strap share the parser and the X2
  writer; the live strap replaces only the Web Bluetooth transport.  The code is in
  `pwa/src/strap/`: the strap interface in the terms of Web Bluetooth, the emulator, the
  workout generator and the parser.
- The live transport (`pwa/src/strap/webbt.ts`) reads a strap over the browser's Web
  Bluetooth: a tap opens the browser's chooser of devices that offer the Heart Rate service
  (0x180D), with the Battery service (0x180F) optional; each connect starts the
  notifications of 0x2A37 and 0x2A19 and reads the battery once, and after a lost link the
  page connects to the same device again with no chooser.  The strap's `dev` is its device
  name, lowercase with dashes, and the browser's device id: `polar-h10-a1b2c3d4:<id>`.  It
  uses the core of the API that Chrome and Bluefy share (requestDevice with a services
  filter, connect, services, characteristics, notifications, reads, and the disconnect
  event).  iOS Safari has no Web Bluetooth, so an iPhone opens the page in Bluefy, and
  Bluefy demands HTTPS.
- The generator drives the heart rate after the load of a profile (warm-up, intervals,
  cool-down) between the resting and the max heart rate, lagging by tens of seconds; the
  spread of RR falls with the load; premature beats with a compensatory pause, skin contact
  losses and battery drain come at set rates.  One seed repeats a run.
- The emulator on a Mac (`pwa/emu/`, `x2heart-emu`) serves the emulator's bytes over real
  Bluetooth, so the sensor page on a phone runs as with a live strap: a BLE peripheral named
  "Polar H10 EMU01" with the Heart Rate service (0x2A37 notify, 0x2A38 read: chest) and the
  Battery service (0x2A19 read and notify).  A central's subscribe to 0x2A37 connects the
  emulated strap.  It plays a generated workout (`gen:<seed>`) or one of the 18 ACTES
  cycle-ergometer tests (`actes:<n>`, PhysioNet, ODC-By 1.0), which it fetches once into the
  user's cache; an RR above 2 s is a gap in the recording and plays as no skin contact.  Keys
  drop the link and take the skin contact off.  It runs on Node through @stoprocent/bleno,
  whose package carries a universal darwin binary, so the Mac needs Node 20 or newer and no
  compiler; the demo serves the package, and npx runs it with no checkout.  CoreBluetooth
  gives a peripheral no call that drops a link, so a drop stops advertising and silences the
  strap while the central stays connected; turning the Mac's Bluetooth off drops the link.
- With no skin contact the emulator sends heart rate 0 with the contact bit cleared and no
  RR.  Assumption: Polar H10 behaves so; check on a live strap.
- TODO: the emulator sends no ECG over Polar PMD; check the ECG packet format against the
  Polar BLE SDK docs when ECG comes.

## 3. Components

```
 ┌──────────────────────────── X2 ───────────────────────────────┐
 │ /home/<u>/heart/hr  sensor  session  ecg     ◄─ PWA writes    │
 │ /home/<u>/heart/limits                       ◄─ doctor writes │
 │ /home/<u>/heart/zones  alerts  calories  recovery  summary    │
 │                 load  hrv  flags             ◄─ userprocs     │
 │ /club/<c>/floor                              ◄─ floor marks   │
 └──────▲──────────────────▲─────────────────────▲───────────────┘
        │ wss              │ wss                 │
  member's PWA     trainer's, doctor's PWA   account service
        ▲ BLE (Web Bluetooth)
  chest strap
```

- PWA: TypeScript, React, the X2 client of x2sdk (ts/lib_x2cli, copied into the repository).
  One PWA with three roles: member, trainer, doctor.  It connects to the strap over Web
  Bluetooth: Chrome on Android and on a computer.  An iPhone needs a native app, since
  Safari lacks Web Bluetooth.
- Userprocs: C++ userprocs on the x2sdk client.  C++ has the full client, a shared-memory
  connection, checkpoints and hot twins.
- Account service: a small HTTP service holding an X2 admin token.  It creates the X2 users
  and the club roles and issues tokens.  No data goes through it.
- A separate server serves the PWA's static files: the X2 gateway serves no static files.

## 4. Streams

Example: Anna trains at the club "Sever", measures HRV at home in the morning, and Dr. Petrov
set her limits.  A year later she moves to another club.  If her streams sit in the club's
directory, the club owns her morning HRV and the doctor's limits, Anna cannot close access,
and she loses her history when she moves.  The trainer, though, needs one directory to find
everyone on the floor.

Insight: the trainer needs to know who is on the floor now and to read their live streams
during the workout, not to own the data.

Solution: the streams sit in `/home/<u>/heart`.  X2 creates the directory `/home/<u>` with
the user (`user <u> -create`), and the member manages its ACL.  The club gets the role
`club-<c>-trainer`; a member who joins the club grants this role read access to their live
streams (section 8).  The club directory `/club/<c>` holds only the floor marks.  What got
harder: the trainer screen opens each member's streams on its own, and the member's PWA
writes and deletes ACL rules when the member joins and leaves a club.

The member's streams, `/home/<u>/heart/<stream>`:

| stream     | writer       | content                                                       | retention        |
|------------|--------------|---------------------------------------------------------------|------------------|
| `hr`       | PWA          | heart rate and RR of each strap notification                  | forever          |
| `sensor`   | PWA          | link, skin contact, strap battery                             | 1 year           |
| `session`  | PWA          | start and end of a workout or a morning measurement           | forever          |
| `ecg`      | PWA          | raw Polar H10 ECG packets, optional                           | 30 days, then S3 |
| `profile`  | PWA          | age, weight, sex, resting heart rate, the member's thresholds | forever          |
| `parq`     | PWA          | PAR-Q+ answers and date                                       | forever          |
| `limits`   | doctor's PWA | max heart rate, limits, who set them and when                 | forever          |
| `zones`    | zones        | heart rate, percent of max and zone once a second             | forever          |
| `alerts`   | zones        | leaving a limit or a zone, loss of contact and link           | forever          |
| `calories` | calories     | calories per minute and since the workout start               | forever          |
| `recovery` | recovery     | heart-rate drop in 60 s after a load                          | forever          |
| `summary`  | summary      | workout summary: time in zones, calories, TRIMP, max          | forever          |
| `load`     | trimp        | TRIMP per day and per 7 days                                  | forever          |
| `hrv`      | hrv          | morning RMSSD and resting heart rate                          | forever          |
| `flags`    | irregular    | "show a doctor" flags                                         | forever          |

The club stream:

| stream            | writer       | content                                             | retention |
|-------------------|--------------|-----------------------------------------------------|-----------|
| `/club/<c>/floor` | member's PWA | entering and leaving the floor: member, strap, time | 1 year    |

## 5. Messages

At the start the messages are JSON: x2sdk cannot register custom types in `/sys/schema`
yet.  When it can, `hr` and `ecg` move to a binary type.

```json
// hr: one 0x2A37 notification
{"sess":"2026-12-11T18:00Z-h10","t":1765476000412,"bpm":128,"rr_ms":[468,471],"contact":true}
// sensor: a record at each change
{"sess":"…","t":1765476000000,"dev":"polar-h10:A1B2C3","link":"up","contact":true,"battery":64}
// session
{"sess":"…","kind":"workout","club":"sever","dev":"polar-h10:A1B2C3","beg":1765476000000,"end":null}
// ecg
{"sess":"…","t0":1765476000000,"fs":130,"unit":"uV","x":[-12,-8,3,41,...]}
// profile
{"t":1765400000000,"age":42,"kg":81,"sex":"f","hr_rest":62,"zone_pct":[50,60,70,80,90]}
// parq
{"t":1765400000000,"ver":"parq+2023","yes":["q1"],"see_doctor":true}
// limits
{"t":1765400000000,"by":"dr_petrov","hr_max":168,"hr_cap":140,"rules":["no_intervals"],
 "text":"cap 140, no intervals","until":1773100000000}
// floor
{"t":1765476000000,"user":"anna","dev":"polar-h10:A1B2C3","event":"in"}
// zones
{"sess":"…","t":1765476001000,"bpm":128,"pct":76,"zone":3,"hr_max":168,"hr_max_src":"limits",
 "src":"zones-v1"}
// alerts
{"sess":"…","t":1765476300000,"kind":"over_cap","bpm":143,"cap":140,"src":"zones-v1"}
// calories
{"sess":"…","t":1765476060000,"kcal_min":9.8,"kcal":412,"src":"calories-keytel-v1"}
// recovery
{"sess":"…","t":1765479600000,"peak_bpm":162,"bpm_60s":131,"drop_60s":31,"src":"recovery-v1"}
// summary
{"sess":"…","beg":1765476000000,"end":1765479600000,"zone_s":[300,900,1500,800,100],
 "bpm_avg":128,"bpm_max":162,"kcal":612,"trimp":131,"drop_60s":31,"ended":"session",
 "src":"summary-v1"}
// load
{"sess":"…","day":"2026-12-11","trimp":131,"trimp_7d":540,"src":"trimp-edwards-v1"}
// hrv
{"sess":"…","day":"2026-12-11","rmssd_ms":41,"hr_rest":58,"src":"hrv-v1"}
// flags
{"sess":"…","beg":1765477000000,"end":1765477060000,"kind":"irregular_rr","src":"irregular-v1"}
```

- `t`, `t0`, `beg` and `end` are the phone's time in milliseconds since the epoch.  The PWA
  converts the strap's time into these milliseconds when the strap connects.
- `sess` joins the records of one workout or one morning measurement.
- `alerts.kind`: `over_cap` (above the doctor's cap), `over_max` (above the max heart rate),
  `no_contact`, `link_lost`, `battery_low`.
- `zones.hr_max_src`: `limits` when a doctor or a test set the max, and `estimate` when no
  max exists and zones takes the estimate 220 - age.  The trainer tile marks the estimate.
  With neither, `pct`, `zone`, `hr_max` and `hr_max_src` are null; `pct` and `zone` are
  also null while the heart rate is 0.  `zone` is 0 below the first bound.
- `summary.zone_s` holds the seconds in zones 1-5; `summary.ended` is `session` when the
  session's end closed the workout and `timeout` when its records stopped (section 7).
- `load.sess` names the workout whose summary brought the record; `load.day` is a UTC
  calendar day, `load.trimp` the TRIMP of that day's workouts so far, and `load.trimp_7d`
  that of the day and the 6 days before it.  The last record of a day holds its totals.
- `src` names the algorithm version.  A recompute of history by a new version writes records
  with the new `src` into a separate stream, and the interface compares the versions.

## 6. Writing with no loss or duplicate

The PWA opens `hr`, `sensor`, `session` and `ecg` with `openWriter(client, path, "append")`.
Records go to IndexedDB first, then `Writer.publish` sends them from number `Writer.next`.
After a drop `publish` answers `ReopenedError` with the stream's current eof; the PWA deletes
the records below the eof from IndexedDB and sends the rest.  X2 drops a record whose number
is taken, so a repeat makes no duplicate (x2 txt/x2/idempotency.md).

- The writer's code is `pwa/src/x2log.ts` (`AppendLog`, the outbox of one stream) and
  `pwa/src/feed.ts` (`MemberFeed`: parser records → `hr`, `sensor`, `session`).  Every 5 s
  `AppendLog` asks for the eof with `Writer.sync` and deletes the records below it from the
  outbox.  The outbox lives in memory for now; TODO: IndexedDB on the sensor page.
- The phones of all members write `/club/<c>/floor`, so it opens in lane mode: append writers
  with one replica tag displace each other.  A floor mark may get lost or repeat; the trainer
  screen also sees a member by their streams.

## 7. Userprocs

| userproc  | reads                              | writes        | does                                                    |
|-----------|------------------------------------|---------------|---------------------------------------------------------|
| zones     | hr, sensor, limits, profile        | zones, alerts | zone by percent of max, leaving the limits              |
| calories  | hr, profile                        | calories      | calories from heart rate, weight, age and sex (Keytel)  |
| recovery  | hr, limits, profile                | recovery      | heart-rate drop in 60 s after the load ends             |
| summary   | session, zones, calories, recovery | summary       | the workout summary                                     |
| trimp     | summary                            | load          | Edwards TRIMP: minutes in a zone × the zone number      |
| hrv       | hr, session                        | hrv           | RMSSD and resting heart rate of the morning measurement |
| irregular | hr, sensor                         | flags         | RR irregularity with good contact                       |

- zones takes the max from the last `limits` record; with none, the estimate 220 - age,
  marked `estimate`.  `over_cap` and `over_max` go to `alerts`, and the load decision stays
  with the trainer.
- hrv takes the morning measurement (`session.kind` = `morning`, 3 minutes lying down) and
  computes RMSSD over the last 2 minutes.
- irregular flags a window of 60 beats where the RR irregularity is above a threshold, only
  with skin contact.  The flag text is "show a doctor", with no disease name.
- Thresholds are member settings in `profile`, with safe defaults.
- The trainer screen shows the percent of max, the zone, the max and its source from the
  last `zones` record of the session the member's `hr` carries, when it trails the last
  `hr` record by 5 s at most, and an `over_cap` or `over_max` alert of that session while
  the heart rate of `zones` stays above the limit the alert names.  Otherwise (zones is down
  or behind, or the fake gateway, which runs no userproc), the screen computes them by the
  same rules (`pwa/src/trainer/tile.ts`) from the last `hr`, `limits` and `profile` records.
- Every record of a userproc carries `src`.
- Every userproc keeps a checkpoint and resumes from its position after a restart.
- zones writes a `zones` record for the first `hr` record of each second, and an `alerts`
  record when an alert starts: `over_cap` or `over_max` on an `hr` record, `no_contact` when
  the strap reports no skin contact or a heart rate of 0, `link_lost`, and `battery_low` at
  or below `profile.battery_low` (15 % by default).  A new `sess` starts every alert anew.
  The skin contact comes from the `hr` or `sensor` record of the latest `t`: the phone
  sends the two streams apart, so the partition may hold a `sensor` record before an `hr`
  record of an earlier time, whose older contact would end `no_contact` and start it again.
- calories integrates Keytel's energy rate over each session's `hr` records: kcal/min =
  (-55.0969 + 0.6309 HR + 0.1988 kg + 0.2017 age) / 4.184 for a man and (-20.4022 + 0.4472
  HR - 0.1263 kg + 0.074 age) / 4.184 for a woman (Keytel et al., J Sports Sci 2005, the
  equations with no VO2max), held at or above 0.  A record with a heart rate counts the time
  since the record before it at its own rate; a gap above 5 s, a heart rate of 0 or no
  skin contact counts nothing.  calories writes a record at each full minute since the
  session's first `hr` record: `t` is the minute mark, `kcal_min` the mean rate since the
  last record, and `kcal` the total since the session began; the last part-minute of a
  workout rides in no record.
- calories takes `kg`, `age` and `sex` from the last `profile` record.  A member with no
  weight or no age gets no `calories` record: a guessed weight would show a number that
  looks measured.  A member with no `sex` (or another value) gets the mean of the two
  equations, which lies within the spread of the two.
- recovery measures the heart-rate drop after each load of a session.  A load is a stretch
  of `hr` records in zone 4 or 5 (zones' rule: the max from `limits`, else 220 - age; the
  bounds from `profile.zone_pct`, else 50/60/70/80/90 %) that lasts 30 s or more; a record
  with no heart rate or no skin contact neither ends nor measures it.  The load ends at
  the last record in zone 4 or 5 when the next record falls below it, and a return to zone
  4 within 60 s continues the load.  The first record 60-65 s after the load end gives
  `bpm_60s`; `peak_bpm` is the highest heart rate of the load, `drop_60s` their difference,
  and `t` the load end.  A record missing in those 5 s, or the heart rate back in zone 4 at
  60 s, gives no `recovery` record for that load.  An interval workout writes one record
  per hard round, and the session's last record is the workout's recovery: the generated
  workout ends with an easy round and a 5-10-minute cool-down.  recovery takes the session
  from `hr.sess`, so it reads no `session`.  A member with neither a max nor an age gets no
  `recovery` record.
- The drop counts from the peak, so it holds the fall to the zone-4 bound and the minute
  after it.  The generator's heart rate follows the load with a 30 s lag and drops 30-70
  bpm; assumption: a real heart drops less, about 15-40 bpm.
- zones runs as a few processes, each over a shard of the members.  A userproc template
  with `-cut` runs one child per stream of a cut, and a cut over `/home/%/heart/hr@eof`
  takes `%` in the middle of the path, but a child reads exactly one input, and zones
  needs four per member; a child per member would also take more memory than the demo
  server has.  So each zones process is one checkpointing reader of the `hr`, `sensor`,
  `limits` and `profile` of its members, with their `zones` and `alerts` as outputs, and
  its snapshot holds one record per member.
- A checkpoint lists every input of the process with its position, about 24 bytes each,
  in one message on the process's shared-memory ring, and the 0.2.1 gateway carries at
  most 65,600 bytes there; a larger checkpoint is dropped (`shm_drop`), the cut is
  rejected, and the process restarts until its budget is spent.  So one process reads at
  most about 2,700 inputs: about 680 members of zones.  `-shmkb` sizes the ring and leaves
  the message bound alone.  Three arrangements keep each checkpoint under the bound:
  - Shards: process i of n reads the members whose user hashes to i mod n (FNV-1a,
    `proc/lib/shard.h`, and `proc/lib/shard.sh` for the start scripts).  Each process has
    its own cut, state stream and anchor, so a checkpoint grows with the members of its
    shard, and n sets the bound: 4 shards of zones hold about 2,700 members.  It needs no
    new message and no X2 change.
  - Only the members who wrote lately: the checkpoint then grows with the members who
    train, not with every member ever made, and each member who comes back costs a
    restart of the budget.  The club's whole pool trains every week, so it fits no more
    members than one process does today.
  - A larger message: no setting of the 0.2.1 gateway raises it.
  Shards it is.  Shard 0 keeps the userproc's name, cut and state, and shard i is the
  userproc `zones_<i>` (`-shard:<i>/<n>`, `-cut:/cut/zones_<i>`, `-snap` and `-anchor`
  under `/userproc/zones_<i>/`).  A floor mark restarts only the shard that owns the
  member.  A change of n moves members between shards.  A moved member's new shard reads
  its streams from the beginning under the same `-since`: zones keeps no state across
  members, so the replay emits the same records at the same positions, and the gateway
  drops those below the output's end; the new shard then writes on from there.  The
  replay reads the moved members' whole history: on the demo, three new shards read about
  10.6 million inputs each in about 55 minutes.
- Every input of a checkpointing reader rides one partition, whose appender orders their
  records, so a resume reads them in the order the first run read.  On the demo X2 every
  member's stream and the floor sit on one partition.
- The first output is known by its place in the declaration order, so zones declares an
  anchor stream it never writes before the members' outputs, and members may come in
  between restarts.
- summary writes one record per workout, a `sess` of `session.kind` `workout`, or a `sess`
  that `zones`, `calories` or `recovery` name with no session record.  Example: a member
  ends the workout at 18:40, and zones writes the last seconds' records a moment later; a
  strap that stopped never ends its session.  Insight: summary needs a clock to wait by,
  and a wall clock would close a workout at another input in a replay.  Solution: the clock
  is the latest time any input names (`t`, `beg`, `end`, of every member and the floor).  A
  workout closes when the clock passes its session's `end` by 2 minutes and the member's
  `zones` reached 10 s before the `end` (`ended`: `session`); when the zones never get
  there (the link dropped before the end), 30 minutes after the `end`; with no `end`, 30
  minutes after its latest record (`timeout`, `end` the last `zones` record).  Records of
  a closed workout that come later change nothing.  With no input at all the summary waits
  for the next one.
- The catch-up of a checkpointing reader (the first start, and a resume from the cut)
  delivers each input's records in order, but the inputs interleaved in another order
  than the partition's (`x2read -inorder` merges them; lib_x2cli does not).  On the
  demo's first start of summary a `recovery` record came before the `session` and `zones`
  of its workout, and the clock, moved by other streams, timed out workouts that a lone
  `calories` or `recovery` record had opened.  So summary takes the records of different
  streams in any order: any of them opens a workout, the `calories` and `recovery`
  records of the latest `t` count, and a close by `end` waits for the member's `zones`.  A
  workout that began before `-since` writes no record, so the first start, whose catch-up
  holds the whole history, writes none of the workouts it cut.  A resume catches up a few
  minutes from its checkpoint, shorter than the 30-minute timeout.
- summary counts the time of `zones` records as calories counts `hr` records: a record with
  a zone counts the time since the record before it, when that one had a zone too and lies
  5 s or less back, in its own zone.  `trimp` is Edwards': the minutes in zone k times k,
  summed over zones 1-5.  `bpm_avg` and `bpm_max` take the `zones` records with a heart
  rate.  With no zone in any record (no max and no age), `zone_s` and `trimp` are null.
- summary's `kcal` is the `kcal` of the session's `calories` record of the latest `t` plus
  its `kcal_min` times the time from its minute mark to the last `zones` record with a
  heart rate: calories writes no record for the last part-minute.  With no `calories`
  record, `kcal` is null.  `drop_60s` is that of the session's `recovery` record of the
  latest `t`, else null.  A workout with no heart rate gets no record.
- trimp writes one `load` record per `summary` record with a `trimp`: it adds the trimp to
  the day of the workout's `beg`, and writes that day's sum and the sum over the day and
  the 6 days before it.  Example: Anna trains at 7:00 and at 19:00; the evening's record
  holds both workouts, and a weekly chart takes the last record of each day.  A `summary`
  with a null `trimp` writes nothing.  A workout that ended below `-since` writes nothing
  and counts in the sums, so the first records after a first start hold the week before
  it.  The snapshot holds each member's daily sums of the 13 days that end on the newest
  day: a summary of one of the newest 7 days reaches 6 days further back.  A summary of an
  older day changes nothing.  TODO: the day follows UTC until a member's time zone
  exists; a workout that crosses midnight counts on the day it began.
- calories, recovery, summary and trimp run the same way, each as one process for every
  member with its own `-run` script, cut, snapshot and anchor.  summary reads the members
  with a `session` or a `zones` stream, and trimp the `summary` of those members and of
  members with a `summary` stream; `trimp-run` makes a member's missing `summary` and
  `load`, so trimp declares a new member's `summary` before summary makes it.  The `-run`
  scripts of calories and recovery also make a member's missing `limits` and `profile`,
  since a checkpointing reader reads only the streams it declared at its start, and the
  gym writes a member's profile after the member's `hr`.

## 8. Access

| who                     | rights                                                                                         |
|-------------------------|------------------------------------------------------------------------------------------------|
| member                  | r, w on `/home/<u>/heart/%`                                                                    |
| role `club-<c>-trainer` | r on `hr`, `sensor`, `session`, `zones`, `alerts`, `limits`, `summary`; r on `/club/<c>/floor` |
| role `club-<c>-member`  | w on `/club/<c>/floor`                                                                         |
| doctor                  | w on `limits`; r on `parq`, `summary`, `load`, `hrv`, `recovery`, `flags`, `ecg`               |
| userprocs               | r on inputs, w on outputs                                                                      |

- A member opens access to the club on joining: the PWA calls `Admin.aclAdd`, that is
  `acl /home/<u>/heart/hr -addperm:club-<c>-trainer:+r` and so on by the table.
- The trainer reads the live streams of the members on the floor: the trainer screen reads
  `/club/<c>/floor`, opens the streams of the members who entered and closes those of the
  members who left.
- A doctor also registers in x2heart and gets an X2 user.  An invite link passes the
  member's name to the doctor; the doctor's PWA shows the members who opened access to them.
- A member closes access to the club or the doctor in one action:
  `acl … -delperm:<principal>` (`Admin.aclDel`).
- Urgent access for one appointment: a member's token `token -create -perm:r -ttl:<sec>` as a
  QR code.  TODO: narrow such a token to one path, or accept that it grants read of
  everything.

## 9. Accounts

- Member signup: the account service runs `user <u> -create -maxstream:<n>`, creates
  `/home/<u>/heart` with its streams and gives the PWA the user's first token.
- Club: the account service runs `role club-<c>-trainer -create` and
  `role club-<c>-member -create`, creates `/club/<c>/floor` and adds trainers and members to
  the roles (`user <u> -addrole:<role>`).
- Login: a login at the account service; the answer is an X2 token with a limited lifetime
  (`-ttl`).
- The account service's rights: c on `/sys/cap/user`, w on `/sys/cap/token`, c on `/club`.
- TODO: check the token revocation flag (x2 txt/protocol/x2cmd/token.md), and whether a token
  for another user can be issued over REST `/api/v1`, or only with the `UGCmdMsg` command.

## 10. PWA screens

1. Trainer, floor (`#/trainer?club=<c>`): tiles of 20-50 members: name, heart rate, percent
   of max, zone color, the doctor's limit, alert, skin contact, low battery, link.
   - The screen reads `/club/<c>/floor` from the last 2000 marks on, then live.  An "in" mark
     adds a tile, follows the member's `hr`, `sensor` and `zones` from the last record and
     `alerts` from the last 20, and reads the last record of `session`, `limits` and `profile`
     at once and every 30 s; an "out" mark, or a `session` record with an end after the entry,
     removes it.  An "in" mark older than 4 hours adds no tile.
   - The gateway refuses a session more open fetches than a bound: 256 for an anonymous login
     on the demo's 0.2.1.  Seven followed streams a member gave 38 members 267 fetches, and
     the refused reads left tiles with no data.  So the screen follows four streams a member
     (50 members take 200 fetches), runs at most 240 reads at once and queues the rest, and
     starts a follow that failed or ended again after 3 s, doubling the pause up to 30 s, so a
     stream created later (`zones` of a new member) shows once it exists.
   - Strap state: "no data" when no `hr` record came for 10 s; "strap out of range" on
     `link: "down"`; "no skin contact"; else "strap connected".  A battery at 15 % or lower
     shows apart: "low battery".
   - Alert: heart rate above `hr_cap` shows "above cap", above `hr_max` "above max".  The
     screen never says which loads are allowed: only where the member stands against the
     limits.
   - The screen's settings (club, default zone bounds 50/60/70/80/90 %, battery threshold,
     silence time) sit in `localStorage` under `x2heart.trainer`; a member's `zone_pct` from
     `profile` replaces the zone bounds for that member.  The X2 token sits under
     `x2heart.token` until the account service exists.
2. Sensor (`#/sensor?club=<c>`): the member's strap over Web Bluetooth.  Connect strap
   picks the strap, creates the member's `hr`, `sensor` and `session` and the club's floor
   where they are missing, starts the session and marks the member in on
   `/club/<c>/floor`, so the trainer screen shows the tile; the page holds the link and
   connects again after each drop.  It shows the heart rate, link, skin contact and
   battery, the records queued and the records X2 holds, and charts heart rate and RR over
   the last 5 minutes.  Drop link cuts the link to exercise the reconnect; End workout
   ends the session, marks the member out and waits until X2 holds every record, and the
   page then links to the member's workout summary, which comes about 2 minutes later.
   - Login: the token sits under `x2heart.token` and the member's name under
     `x2heart.user`; the link `#/sensor?user=<u>&token=<id.secret>` stores both and leaves
     the address bar.  The token is the member's own, never root's.
3. Member, now: heart rate, zone, calories, workout time, strap state.
4. Member, workout summary (`#/member?user=<u>`): the workouts of the member's `summary`
   stream, newest first (date, start, duration, TRIMP, kcal), and the chosen one, the newest
   by default: duration, minutes in zones 1-5 as a bar in the zone colors of the trainer
   screen, average and max heart rate, kcal, TRIMP, and the heart-rate drop 60 s after the
   last load.
   - The page reads the last 50 records of `summary`, then follows it, so a workout shows
     about 2 minutes after it ends with no reload; a record with the `sess` of a workout
     shown replaces it.  A missing stream is read again every 3 s.
   - The member comes from `?user=`, else from `x2heart.user` of the sensor page's login;
     the page stores no login, since `#/member?user=<u>` also shows another member to a
     reader the member's ACL lets in (the demo's anonymous login).
   - A null value says why: no `zone_s` and `trimp` "no max heart rate set", no `kcal` "no
     weight or age in the profile", no `drop_60s` "no recovery measured".  A workout that
     `ended` by `timeout` says the strap stopped sending and the workout ends at its last
     record.  The page states measurements and judges no value.
5. Member, progress (`#/member?user=<u>&view=progress`, the second view of the member page):
   the weekly load, the workouts per week and the heart-rate recovery of the last 90 days.
   - The view reads the last 1000 records of the member's `summary` and `load`, then follows
     both, so a new workout and its load show with no reload.  1000 records hold 90 days of
     11 workouts a day.
   - Weekly load: a point per UTC day of the last 90: the `trimp_7d` of the day's last `load`
     record; a day with no `load` record takes the sum of the daily `trimp` of its 7 days.
   - Workouts per week: the `summary` records of each of the 13 spans of 7 days that end
     today, each span the window of its last day's `trimp_7d`.
   - Recovery: the `drop_60s` of each workout of the last 90 days, with the median and the
     count of the last 30 and of the last 90 days; a workout with no `drop_60s` counts apart,
     as "no recovery measured".
   - Morning HRV and resting heart rate: a line says that no morning measurement exists yet;
     the `hrv` stage fills it.
   - The view states measurements and judges no value, like the workout summary.
6. Member: PAR-Q+, morning measurement, access: who has it, to what, a "close" button.
7. Doctor: the list of members, the limits form, a report: summaries, load, HRV, "show a
   doctor" flags.

## 11. Deployment

- One server: docker compose of the X2 server image, the userprocs, the account service and
  nginx with the PWA's static files and TLS.
- Demo server (Hetzner, next to x2-tix): Caddy serves the PWA at heart.2-29-187-39.sslip.io
  and relays it to the X2 gateway; the systemd unit x2heart-gym runs the gym simulator in
  podman (`scripts/deploy-demo.sh`).  The trainer screen there logs in with no token, which
  reads `/club/sim` and the simulated members' homes, since root writes them.  A phone member
  of the demo (`scripts/demo-member.sh`, user `iphone01`) gets the role `club-sim-member` of
  section 8 and its own home, which X2 closes to other users, so the script grants `all` r on
  `/home/<u>/heart` for the screen.
- The demo X2 keeps every record: one partition, with no retention, holds every user stream,
  x2-tix's and the gym's alike, so a retention would age out x2-tix too.  The gym plays a club
  open 06:00-23:00 Berlin time, about 265 member-hours a day, with peaks of about 25 and 29
  members before and after work; each member on the floor writes 3-5 MB of disk an hour, which
  bounds how long the demo's disk lasts (AGENTS.md).
- The demo X2 runs the userprocs zones, calories, recovery, summary and trimp from
  `/x2sdk/temp/x2heart/<name>`, on the volume `x2temp` of the container x2, so the binary
  outlives the container that x2-tix makes again.  Each reads every member under `/home`
  with an `hr` stream (summary and trimp: a `session` or `zones` stream) and the floor
  `/club/sim/floor`; its `-since` is the moment of its
  creation, so the history before it writes no record.
- Cloud: x2aws.
- Archive: x2s3 uploads `ecg` older than 30 days.
- WARNING: the X2 docs describe no encryption of data at rest.  The OS encrypts the data
  volume (LUKS or an encrypted cloud disk).  X2's traffic between nodes is open, so the
  cluster sits in a private network.

## 12. What X2 gives

| X2 feature                      | where in x2heart                                                    |
|---------------------------------|---------------------------------------------------------------------|
| many live streams               | 50 members on the floor, several streams each                       |
| low latency                     | heart rate on the trainer tile within a fraction of a second        |
| one stream for many readers     | floor, member's phone, trainer and report with no copies            |
| append writes that drop repeats | heart rate and RR with no duplicates after BLE and network drops    |
| TS client in the browser        | the PWA writes and reads streams with no API server of its own      |
| user directory, roles and ACL   | access for the club and the doctor with no rights system of its own |
| userproc with a checkpoint      | userprocs resume after a restart                                    |
| stream log                      | recompute of history by a new userproc version                      |
| multires index                  | trends of resting heart rate, HRV and load over a month and a year  |
| x2s3                            | a long archive of raw ECG                                           |

Assumption: the latency from a write to a reader in X2 is under a second; stage 1 measures
it.

## 13. Stages

The steps of the app's base:

1. One strap in X2: Polar H10 or the emulator, a browser page, Web Bluetooth, `hr`, `sensor`,
   `session` and optionally `ecg` into streams, a live chart.  Check: a link drop, a
   reconnect, no record lost or duplicated.
2. Gym simulator: recorded or generated workouts played as 30-50 members through strap
   emulators.
3. Trainer screen: zones, alerts, strap state; the zones userproc.
4. Userprocs calories, recovery, summary.
5. Member screen with progress (trimp, hrv), PAR-Q+, then doctor access to limits and
   reports, irregular.

Stage 1, a live gym on one cluster, is done after step 3: a simulator of 50 members writes
into one X2 cluster for an hour, the trainer screen shows each, and the link-drop test
passes.  Step 1 runs on the sensor page against a strap emulator over Bluetooth; it gets
checked on a live Polar H10 when a strap arrives.

Stage 2: steps 4 and 5.

Later: Polar H10 ECG over PMD and ECG detectors (qrs, rhythm) checked on PhysioNet
recordings (MIT-BIH), a native iOS app, other sensors.

## 14. Checks

- `pnpm sim` in `pwa/` (`pwa/sim/`) plays a gym: N members (40 by default), each with a
  Polar H10 emulator, an X2 client, a start time and limits as a doctor would set them.  Each
  writes `/home/gymNN/heart/hr`, `sensor`, `session`, `limits` and `profile` and marks in
  `/club/<c>/floor` in real time.  Options drop the strap link and the X2 connection at
  random rates, drive a member above the cap (`--over`), remove the contact (`--nocontact`)
  and turn a strap off (`--stop`).  `--continuous` keeps N members on the floor from a pool
  of 2 × N: a member whose workout ends leaves, and 1-5 minutes later another member of the
  pool arrives with a new workout, so the floor holds members at every stage of a workout.
  SIGTERM ends every workout on the floor and marks each member out, and a continuous gym or
  a club starts by marking out the members of its pool whose last floor mark is `in`, as a
  crashed gym leaves them.
- `--hours <open>-<close>` plays a club, which the demo server runs (`pwa/sim/club.ts`).
  Example: a pool that trains around the clock gives each member about 16 workouts a day and
  a weekly TRIMP near 10,000, where a hard real week stays under about 1,000.  A club opens
  at set hours, and each member comes a few days a week.  So the planner makes each member's
  week a pure function of the seed, the member and the calendar of the club's time zone
  (`--tz`): 2-5 visits a week (`--week`) on days spread apart, at a habitual hour or now and
  then another, of 30-80 minutes (`--minutes`) that end by the close.  A visit the day after
  a visit is easy, at 70 % of the loads, so a hard workout always follows a rest day.  The
  arrivals of an hour follow a fixed weighting: a crowd before work, a smaller one at lunch,
  the largest after work.  The hourly target of the floor is the expected number of members
  on it, over the plans of a large sample of members; the pool, members `m001` and on, is as
  large as a target peak of N takes, about 19 × N.  A gym that restarts plays the same plan.
- A deploy restarts the club's gym.  Example: when the stop ended each session and the
  restart began the visits in progress again, m037's visit got two sessions and two
  summaries.  Insight: the plan, which the restart shares, names each visit, so the
  session can take its name from the visit, and the session stream tells whether the
  visit is open.  So a session's `sess` is the minute of the planned arrival and the strap;
  the club's stop marks each member out, which takes the tile off the trainer screen, and
  writes no end; the restarted club reads the last `session` record of each member whose
  visit is in progress, goes on with the rest of the visit's workout under that `sess` with
  no new start record when it is open, skips the visit when it ended, and starts it afresh
  when no session of it exists and 10 minutes are left.  A club that stays down leaves its
  sessions to summary's 30-minute timeout (`ended`: `timeout`).  Rejected: skipping every
  visit in progress, which empties the floor after each deploy for up to a visit's length.  `--scale` makes the club's clock run 1/scale times as fast,
  from `--clock`, for a check.  At its start the club creates every member's home and
  streams, so a userproc that starts after it lists every member.
- `pnpm sim:check` in `pwa/` checks that each record reaches the streams once:
  1. Start a local cluster (`bin/x2sup -temp -daemon` of `X2ROOT`), or take the one that
     `--initdir`, `--gw` or `--fake` names.
  2. Play 40 members for 180 s, with strap and X2 drops at 30 an hour per member; the first
     member to start drops its strap 5 s into its workout and its X2 connection 2 s later,
     so a short run sees both kinds of drop.
  3. Check that drops happened and that the outboxes sent the records again from the eof
     after a reopen.
  4. Read each member's `hr`, `sensor` and `session`; check that each stream holds each
     parser record once, in order.
  5. Check that `sensor` holds a `link: "down"` record for each strap drop, that `session`
     ends with an end time, `limits` and `profile` with the member's, and that the member's last
     floor mark is `out`.
  6. With `--continuous`, check that a member left `in` by a crashed gym gets marked out,
     that each member who left got a successor, that the floor
     held 80 % of N on average, and that two visits of one member played different workouts;
     `--term <s>` ends the run by SIGTERM.
  7. With `--hours`, check that the floor stays empty while the club is closed, that the
     floor's mean of each hour of the first day comes within 20 % of what the plan puts on
     the floor then, that the plan of 28 days comes within 15 % of the hourly target, that
     the gym played every planned visit of the run and no other, and that the plan gives
     each member 2-5 visits in each of 8 weeks, a visit the day after a visit easy and every
     other hard.  `--restart <s>` stops the gym at second s, checks that no member stays on
     the floor and that the stop left the visits in progress open, starts a second gym from
     the club's clock there, and checks that it went on with those visits and that each
     member's `session` starts each `sess` once, named by a visit of the plan.  A club's
     `session` may end with the session its stop left open.
- `--fake` writes to a gateway in the process (`pwa/sim/fakegw.ts`): it holds streams in
  memory and loses frames in flight on a drop (500 ms delay).  So the check runs where no
  cluster starts.  A read whose range ends past the eof follows the stream's tail.
  `pwa/sim/fakews.ts` serves this gateway to the browser over WebSocket:
  `pnpm sim --fake --serve <port>` and `X2HEART_GW=127.0.0.1:<port> pnpm dev`.
- `pnpm check:trainer` in `pwa/` (`pwa/check/trainer.ts`) checks the trainer screen:
  1. Start a local cluster, or take the one that `--initdir`, `--gw` or `--fake` names;
     start the dev server on port 5191 and play 40 members for 80 s: gym03 goes above the
     cap, gym05 loses contact for 30 s, gym07's strap turns off for 30 s, gym09 leaves at
     40 s.
  2. Open `#/trainer` in headless Chrome through playwright-core.
  3. Check that the screen shows one tile per member, that gym09's tile goes with no reload,
     that gym05 shows "no skin contact", gym07 "no data", and gym03 "above cap".
  4. Check that each live tile's heart rate is one the member sent, and that the zone and
     the alert follow from that heart rate and the member's limits.
  5. Check that after the workouts end only gym07's tile stays: a strap that turns off
     closes no session.
- `pnpm check:sensor` in `pwa/` (`pwa/check/sensor.ts`) checks the sensor page:
  1. Start a local cluster, or take the one that `--initdir`, `--gw` (with the member's
     token) or `--fake` names; start the dev server on port 5192 and open `#/sensor` in
     headless Chrome through the login link, with `pwa/check/fakebt.ts`, an emulated Polar
     H10 behind a fake `navigator.bluetooth`.
  2. Check that the link stored the user and the token and left the address bar.
  3. Tap Connect strap; check that the page asked for the Heart Rate service, shows a heart
     rate, and that the trainer screen shows a live tile for the member.
  4. Tap Drop link, then take the strap out of reach for 4 s; check that the link goes down
     and up each time.
  5. Tap End workout; check that the page reports every record in X2, that the tile goes,
     and that the page links to `#/member?user=<u>`.
  6. Read `hr`, `sensor` and `session` back; check that each holds each record the page
     queued once, in order, that `sensor` holds the link going up and down at each connect,
     drop and the end, that `session` ends with an end time, and that the member's last
     floor marks are `in`, then `out`.
- `pnpm check:member` in `pwa/` (`pwa/check/member.ts`) checks the member page, both views:
  1. With `--fake`, write `summary` records by hand into the member's stream, each with its
     `load` record: a full one, one with every nullable value null, one that ended by
     timeout, and a history over 14 weeks; with `--gw` or `--initdir`, write nothing and read
     the last 50 records of the member's `summary`.
  2. Start the dev server on port 5193 and open `#/member?user=<u>` in headless Chrome, with
     no token.
  3. Check that the page lists each workout once, newest first, with its duration, TRIMP and
     kcal, and that the detail shows the newest.
  4. Click each workout; check that the detail shows its minutes in zones, heart rate, kcal,
     TRIMP and drop, the reason of each null value, and the timeout note.
  5. With `--fake`, append a workout; check that it shows first with no reload.
  6. Open the progress view; check that the weekly load shows the `trimp_7d` of each day of
     the last 90, the workouts of each week, and each workout's drop with the medians and
     counts of 30 and 90 days, against the last 1000 records of `summary` and `load`.
  7. With `--fake`, append a workout and its `load`; check that the progress view shows them
     with no reload.
  8. Check that no text on either view names a diagnosis or judges a value.
- No recorded workouts exist: physionet.org holds no open set of continuous chest-strap RR
  during workouts.  MMASH (ODbL): strap RR over a day with no workouts;
  wearable-device-dataset (ODC-BY): IBI from an E4 wristband during exercise with gaps over
  half the time; EPHNOGRAM (ODC-BY): ECG with no RR; Treadmill Malaga: heart rate with no
  RR, a license with review.  The generator plays every member; `--rr <file>` (RR in ms, one
  per line) plays one's own recordings, which sit in `pwa/sim/rr/` out of git.
- `pnpm test:strap` in `pwa/` checks the emulator and the parser:
  1. Parse 0x2A37 notifications written as bytes by hand: heart rate uint8 and uint16, with
     RR and without, each contact state; check that the fields are right.
  2. Play a recording and a generated workout through the emulator; check that each RR with
     contact arrives once, in order, and that contact and battery are those the source gave.
  3. Drop the link; check that the RR during the drop are lost in one piece, and that after
     the reconnect they go on with no repeats.
  4. Check that the heart rate of a generated workout stays between rest and max, and that
     premature beats come at the set rate.
- The link-drop test of step 1 breaks BLE and the network mid-workout and checks the
  records:
  1. Write `hr` from the emulator, breaking the link and restoring it.
  2. Check that `hr` has no gaps and no repeats against a run with no drops.
- The userprocs get checked on recorded workouts: zones, calories, recovery, summary and trimp match
  a hand computation; a restart of a userproc leaves its output unchanged.
- `test/<name>/check.sh` checks a userproc (zones, calories, recovery, summary, trimp):
  1. Run `rule_test.cpp`, the rules on records written by hand, with no X2.
  2. Fold the three phase files through `ref.cpp` into the output of a run that never
     stopped.
  3. In a throwaway container of the pinned x2sdk image on the demo server, start a
     one-node X2, write phase 1, run the userproc, stop it, write phase 2, start it again,
     and write phase 3, whose new member's floor mark restarts it.
  4. Check that each member's output holds the reference's records, each once, in order;
     that the userproc resumed from a checkpoint and restarted for the new member; and that
     its anchor stays empty.

## 15. Open questions

- How 30-50 straps in one gym reach X2: each member's phone or a gym hub.  How many BLE
  connections one browser holds through Web Bluetooth is unchecked.
- PolyForm Noncommercial against a product sold to clubs: it needs a commercial AlgoX2
  license; an X2 showcase that sells nothing stays noncommercial.
- Workout recordings with RR intervals: ACTES holds the RR of 18 cycle-ergometer tests
  (section 2); no open set of strap RR during club workouts is found; the club's own
  recordings with the members' consent.
- How many subscriptions one WebSocket connection of the trainer screen holds: 50 members
  with 3-4 streams each.
- A read-only token for one path (section 8).
- Token revocation and token issue over REST (section 9).
- The Origin check on the gateway's WebSocket: not found in the X2 docs.
- The record size limit: not found in the X2 docs; a Polar H10 ECG packet is small.
- How the hrv and trimp userprocs write `x2.MetricBlockMsg` for the multires index (the
  sample is samp_tsdb).
