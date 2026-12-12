# AGENTS.md

This directory holds the TypeScript client of X2.
[/txt/x2sdk/agents/ts.md](/txt/x2sdk/agents/ts.md) says how the client is built
and how an app uses it, and the SDK carries that page here.  Before changing
anything, read [/txt/rule/sdk.md](/txt/rule/sdk.md), which says which layer
owns which work and where a new behavior goes.

The facts of this tree:

- The x2cli library is `x2cli.ts`, the loop is the `Client` in `client.ts`, the
  `Writer` is in `writer.ts` and the `Reader` in `reader.ts`.
- `ts/x2ui/__tests__/lib-layering.test.ts` checks the import directions between
  them, and that the x2cli library imports only the generated codecs and
  reaches no socket, clock or timer.  It lists the layer of every file here, so
  give a new file its layer there.
- A change to the x2cli library or to the loop is made in every language
  together.  [/txt/x2/x2cli.md](/txt/x2/x2cli.md) is the x2cli library's
  contract.
- The conformance comptests (`atf_x2cli.%`) check each client's atf_x2cli
  against lib_x2cli's.  TypeScript's driver is `ts/x2cli/atf_x2cli.ts`, and the
  comptests it passes are the rows of `atfdb.implcomptest` that name the impl
  `ts`.
- TypeScript's x2read and x2write are `ts/x2cli/tsx2read.ts` and
  `ts/x2cli/tsx2write.ts`.  They take the C++ tools' command line over a
  `Client` and share `ts/x2cli/x2tool.ts`, and the x2tests they pass are the
  rows of `atfdb.implx2test` that name `ts`.
- `pnpm test` in `ts/x2cli` runs the client's unit tests, which citest
  `ts_unit` runs.
