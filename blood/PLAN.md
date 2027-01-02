# Plan for the Blood version

The five stages in [PORTING.md](PORTING.md) are split into parts. Each part gets its own thread, branch and pull request, and
starts from `main` after the pull request of the part before it is merged. One thread works at a time, because the computer
crashed when several heavy jobs ran together. A part's pull request updates its row here.

Line counts are Go lines without tests, at the pinned commit. "Same as Go" means the existing comparison program in
`tools/oracle` or the reference baselines in `ts-ref` show no difference.

| Part | Work | Go lines | Done when | State |
| --- | --- | --- | --- | --- |
| 1 | Scanner and parser | | Trees same as Go | Merged (PR 1) |
| 2a | How trees, symbols and types are shared by threads; binder | 4k | `tools/oracle/binder` same as Go | Merged (PR 2) |
| 2b | File system, `package.json`, semver, module resolution | 12k | `tools/oracle/module` same as Go | Merged (PR 8) |
| 2b2 | tsconfig and command-line parsing, `--showConfig`, output paths | 8k | `tools/oracle/tsoptions`: options, file lists, their order and the config diagnostics same as Go | Merged (PR 13) |
| 2b3 | Content mapper process, loading a program | 9k | File lists, their order, include reasons and the loading diagnostics same as Go; every project in `bench/projects.json` that is tried loads the same files | Merged (PR 14) |
| 2c | What the checker imports, first half: printer, nodes made by code, source maps, evaluator | 13k | `tools/oracle/printer` and `sourcemap` same as Go | Merged (PR 20) |
| Style | The Blood code of all parts so far, written the way Blood itself is written ([rules](PORTING.md#how-blood-code-is-written-here)) | | Every comparison same as Go and no part slower than before | Merged (PR 27) |
| 2c2 | What the checker imports, second half: pseudochecker, astnav, module specifiers with `collectPackageNames` and `GetSymlinkCache` of `program.go` | 4k | `tools/oracle/modulespecifiers`, `astnav` and `pseudochecker` same as Go | Merged (PR 29) |
| 2d1 | Checker, the foundation: symbols, aliases, declared types, type nodes, members, signatures, unions, intersections, indexed and mapped types, instantiation, constraints, type facts; expressions only as far as types of symbols need them | 19k | `tools/oracle/checker` same as Go, without the questions that need a function of a later part (0.6% of those asked for the test suite; for 0.4% of its programs already a new checker needs one) | Done, in review |
| 2d2 | Checker, relations: assignability, subtype reduction, conditional types, inference, variances, the node builder and the accessibility of symbols, `.symbols` baselines, and the test runner | 13k | `tools/oracle/checker` same as Go with the relations asked, too; every `.symbols` baseline that the Rust version passes | |
| 2e1 | Checker, expressions: calls, contextual types, narrowing by control flow, JSX | 12k | `tools/oracle/checker` same as Go for the type of every expression; the `.types` baselines that reach no unported function | |
| 2e2 | Checker, statements and declarations: unused names, grammar checks, decorators, the services and the emit resolver | 11k | All `.errors.txt`, `.types` and `.symbols` baselines pass that the Rust version passes; walks to ancestors measured again ([why](PORTING.md#numbers)) | |
| 2f | Checker threads, speed and memory of the whole check | | Same results at 1, 4 and 8 checkers; the speed rule holds for complete checks, against the default and the fast mode of Rust | |
| 3a | JavaScript output and source maps | 20k | `.js`, `.js.map` and `.sourcemap.txt` baselines | |
| 3b | Declaration output | 4k | `.d.ts` parts of the baselines | |
| 3c | Command line, incremental builds, `--build`, watch | 17k | `tools/oracle/tsctests` and `incremental` same as Go | |
| 4a | Language service features and formatting | 47k | Fourslash groups that the Rust version passes | |
| 4b | Language server and project system | 36k | `tools/oracle/lsp`; Fourslash through the server | |
| 4c | API server | 18k | The API checks that the Rust version passes | |
| 4d | Lint (the Rust crate and tsgolint are the reference) | | The lint baselines that the Rust version passes | |
| 5 | Switch the npm packages, WebAssembly and playground to Blood; remove the Rust code | | Every check above with Blood only | |

A part that turns out too large for one thread is split in two before the work starts, and this table says so.

## Rules for every part

- `AGENTS.md`, `docs/PORTING.md` and `PORTING.md` apply. The Go code at the pinned commit decides; the Rust code is only a second
  opinion. Never edit files in `ts-ref`.
- New Blood code follows [How Blood code is written here](PORTING.md#how-blood-code-is-written-here) from its first commit. Fix style in the part that
  writes the code, and leave no lint advice.
- Results stay identical to Go. No speedup is worth a different result, a skipped check or a data race.
- Every part must be faster than the Rust version. See "Speed" below.
- Say exactly what was checked and what was not. Never weaken a comparison or leave out a file to make it pass; list what differs.
- Reuse the comparison programs in `tools/oracle`. A new one is a small addition there, in Go and Blood, with a job in
  `.github/workflows/blood.yml`.
- A function that is not ported yet stops the program with its Go name. It never returns a made-up value.
- One heavy job at a time, at most four worker processes, no memory stress tests.
- When something in Blood blocks the work, make the smallest program that shows it and write it down in `PORTING.md` with the
  workaround.
- The pull request goes to the fork, never to its parent. It stays open until the maintainer merges it.
- Before the pull request, update `PORTING.md` with what the next part must know.

## Speed

The maintainer requires maximum performance in every part, for real use and not only for benchmarks. A part is not done while it is
slower than Rust.

- Compare wall time, instructions retired and peak memory with the Rust version: same machine, input and thread count, release
  against release and PGO against PGO, repeated and interleaved. Blood must win on wall time and instructions, and must not use more
  memory.
- Both sides do the same work and keep the same results. Work that is left out or put off to a later phase does not count as a gain.
- Measure what users run: the projects in `bench/projects.json` as soon as a part can load them, small and large files, cold and
  warm runs, one thread and the default number, and for the language server the time per request. Before that, use the conformance
  and library files.
- Report each project or kind of input, not only the total. One that is slower than Rust is a defect to fix, even when the total is
  faster. Also look for inputs whose time grows faster than their size, and compare them with Go and Rust.
- Nothing may depend on recognizing a benchmark: no special cases for its files, names or sizes, and no limits tuned to it. Keep
  some inputs out of tuning and PGO training, and check the final numbers on those.
- Choose data layouts for speed from the start: they are hard to change later. After the port is correct, profile and improve until
  the profile shows no clear waste, not only until Rust is beaten.
- A later part must not slow down an earlier one. Measure the earlier parts again before the pull request.
- If a part cannot reach this, it is blocked, not done: report the numbers, the profile, what was tried and the options.
