## x2heart: guidance for coding agents
<a href="#x2heart-guidance-for-coding-agents"></a>
This file guides an AI coding agent, such as Claude Code, Codex or Cursor, that
works in the x2heart repository.  The repository carries it at the top as
`AGENTS.md`, where agents look for it.

### What this repository is
<a href="#what-this-repository-is"></a>
x2heart is a personal heart-monitoring app on x2sdk.  A Polar H10 sensor sends
ECG over Web Bluetooth to a PWA in the browser; the PWA writes it to X2 streams,
and userprocs in X2 find beats and compute heart rate, HRV and rhythm episodes.
The owner opens the data to a doctor or a relative and closes it again.

x2heart is no medical device: an episode marks a stretch of ECG to look at, and
makes no diagnosis.  The X2 server runs under the PolyForm Noncommercial
license, which allows personal use.  [docs/design.md](docs/design.md) holds the
design: streams, messages, userprocs, access, deployment and stages.

Run every command from the top directory.

### Where each part lives
<a href="#where-each-part-lives"></a>
NOTE: today the repository holds `README.md`, `AGENTS.md` and `docs/` alone;
the other directories come with the MVP (docs/design.md, section 13).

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
- `proc/<name>/`: one C++ userproc each: `qrs`, `quality`, `rhythm`, `hrv`,
  `notify`.
- `accounts/`: a small HTTP service that creates the X2 user and issues tokens.
- `deploy/`: docker compose, nginx with the PWA static files, TLS.
- `test/`: replay of PhysioNet recordings into `ecg` and the checks on them.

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
- The PWA writes `ecg` in append mode, with no packet lost or duplicated
  (docs/design.md, section 6).
- Every record a userproc writes carries `src`, which names the algorithm
  version (`qrs-v1`).
- Every userproc keeps a checkpoint and resumes from it after a restart.
- A threshold is an owner setting with a safe default.
- No text of the app promises a diagnosis.
- Keep real ECG recordings and tokens out of git.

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
