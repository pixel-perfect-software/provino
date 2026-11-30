# @provino/bench: reference notes

Reference sections moved out of `CLAUDE.md` to keep it short. Never loaded automatically.

## `provino-bench profile` (B29a)

`pnpm provino-bench profile <suite> --runner provino|provino-native|jest [--bin source|built] [--cache warm|cold] [--pool forks|threads] [--maxWorkers n] [--interval <us>] [--out <dir>] [--timeout <min>]`, and `profile --self` for this repository's own test run (the root `package.json`'s `test:provino` script, read from it; it needs `pnpm build` and takes no suite or `--runner`). The flag is `--maxWorkers`, as in `provino run`. `--pool` and `--bin` are refused with `--runner jest`, which picks its own workers and has no Provino bin.

**What it does.** One run under `node --cpu-prof`: the coordinator and every worker write a `.cpuprofile`. Forked workers do, and so do worker threads (`--pool threads`) and Jest's workers. `--cache warm` (the default) does one unprofiled run first to fill the caches; `cold` deletes them. The output directory (default `.results/profiles/<time>-<suite>-<runner>-<bin>-<sha7>/`, which must not exist) holds the profiles, `summary.json` and `summary.txt`, whose first line says the profiler slows the run. Compare shares, never its milliseconds with a timed run; it is `local` at best and never a result.

**How the summary reads.**

- Every sample is in exactly one phase row (`phases.ts`: worker start, transform, resolve, module load, module evaluate, environment, test runtime, test bodies, messaging, reporting, coordinator, gc, program, idle, unattributed).
- `idle` has no share: shares are of non-idle CPU.
- The structural rows (`fork-start`, `process-copy`, `file-registry`, `wrapper-compile`) are inclusive time inside the phases, not extra time on top: they say how much of a phase one named function accounts for, so they don't sum with the phases.
- The run report (the runner's own normalized JSON) is read beside the profiles, so the summary can set the run's wall time and counts against the CPU it sampled.
- Also printed: per-worker boot and the top self-time functions.
- `--runner jest` is summarized by package only (no phase rows for Jest's internals). It is profiled **in band** (`--runInBand`, one process, so no worker profiles) unless `--maxWorkers n` is given: with `--cpu-prof` on Jest's forked workers, V8's CPU sampler left some of them stuck in native code (macOS, Node 24.22.1; 11 workers at the default 1000 us hung in 5 of 5 tries, 10000 us in 1 of 5, `-w 4` in 2 of 4), and Jest then waits for them for ever; a bare `node --cpu-prof jest` does the same. `--maxWorkers` opts back in and can hang until `--timeout`.

**Seams for tests.** `run.ts` takes `ProfileDeps` (`paths`, `now`); `cpuprofile.ts`, `phases.ts` and `summary.ts` are pure, with tests on small hand-built profiles (`test-support.ts`). `summary.ts` digests one profile at a time (`digestProfile`: time summed per call-tree node, each node classified once) and `mergeDigests` puts the digests together. The rules in `phases.ts` name functions of the runner (`RULE_FUNCTIONS`); a test holds each name to the packages' sources, so a rename that would move samples to `unattributed` fails it.
