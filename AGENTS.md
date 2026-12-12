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
NOTE: today the repository holds `README.md`, `AGENTS.md` and `docs/` alone;
the other directories come with stage 1 (docs/design.md, section 13).

| part                 | directory        | design.md section |
| -------------------- | ---------------- | ----------------- |
| PWA                  | `pwa/`           | 3                 |
| X2 TypeScript client | `pwa/lib_x2cli/` | 3                 |
| userproc             | `proc/<name>/`   | 7                 |
| account service      | `accounts/`      | 3, 9              |
| deployment           | `deploy/`        | 11                |
| test                 | `test/`          | 14                |

- `pwa/`: TypeScript, React, Vite and pnpm; its layout follows
  `/home/ykarakul/x2/ts/samp_synth`.
- `pwa/lib_x2cli/`: a copy of `ts/lib_x2cli` from x2sdk.
- `proc/<name>/`: one C++ userproc each: `zones`, `calories`, `recovery`,
  `summary`, `trimp`, `hrv`, `irregular`.
- `accounts/`: a small HTTP service that creates the X2 users and the club
  roles and issues tokens.
- `deploy/`: docker compose, nginx with the PWA static files, TLS.
- `test/`: the gym simulator, which plays 30-50 emulated straps into the
  members' streams with forced link drops, and the checks on them.

### Building
<a href="#building"></a>
Build the PWA in `pwa/` (once it exists):

```
cd pwa && pnpm install && pnpm build && pnpm typecheck
```

TODO: decide how to build the C++ userprocs against x2sdk.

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
  version (`zones-v1`).
- Every userproc keeps a checkpoint and resumes from it after a restart.
- A threshold is a member setting with a safe default.
- No text of the app promises a diagnosis.
- Keep real recordings of members and tokens out of git.

### Copies
<a href="#copies"></a>
These files are copies, and the next copy overwrites a change made here, so
edit the source in x2sdk, copy it again, and name the source commit in the
commit message:

| copy             | source                   |
| ---------------- | ------------------------ |
| `pwa/lib_x2cli/` | `ts/lib_x2cli` of x2sdk  |

### Documentation
<a href="#documentation"></a>
The docs are markdown under `docs/`, in Russian.  [README.md](README.md) is the
map of the repository.  Change [docs/design.md](docs/design.md) in the same
commit as the streams, messages, userprocs or access it describes.
