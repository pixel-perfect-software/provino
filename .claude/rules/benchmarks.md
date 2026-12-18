---
paths:
  - "packages/bench/**"
---

# Benchmark rules

- **The protocol is Track 12 R5/R6.** Interleave Provino and Jest runs, the order alternating each round (D302), because a fixed order always hands whatever one run leaves for the next (file cache, pending writes, memory) to the same subject (10 warm, 5 cold per suite), report median ratios with a bootstrap 95% CI, and sample tree RSS. Don't invent a different protocol.
- **Label every record** with one of: `local` (any laptop or CI box; development signal only); `desktop` (the pinned-core container on Tyler's desktop, Phase 0–1 provisional numbers); `pinned` (the same container under the full protocol, with turbo off and a fixed clock, set up by B18; DECISIONS D66; `provino-bench` refuses the label unless every condition is read back from the machine, see `wiki/pinned-bench.md`). GO is decided by two full kill-checks on a quiet machine, on different days, with the same verdict, recorded by the maintainer. Those two records' ratios against Jest may appear publicly with the machine named, never as absolute times. Every other `local` number is a development signal and is never presented as a result.
- **Never cherry-pick.** No dropping runs, re-running until it's faster, or excluding suites without a written reason in the record.
- **Gates compare against fixed thresholds** (D310: the upper bound of Provino ÷ Jest ≤1.00, warm and cold, so no slower than Jest; registry/none ≤3.0). D5's 0.50 warm and 0.80 cold are reported beside each suite as targets and never decide. Never edit a threshold to pass; the floor is printed as information and moves no bar; `KILL_CRITERION` is never edited. The mechanics are in `packages/bench/CLAUDE.md`. `provino-bench kill-check` applies them in `src/kill-check.ts` (`KILL_CRITERION`). A `--dry-run` record (Jest standing in for Provino) is a wiring check, never a result. Suites that can't run yet stay listed as pending in `R6_SUITES` and keep the verdict provisional. See `packages/bench/CLAUDE.md`.
- **Synthetic suites** (app-N, mock-heavy-N, isolate-heavy, jsdom-N, snapshot-N) are our own MIT-clean generators. Don't copy Bun's.
- **PR regression checks** use instruction counts (cachegrind, `--predictable`), not wall time.
- **No CI job runs a benchmark, an instruction count or a timing guard on its own.** Measurements are one-time manual runs. A heavy workflow (the install matrix, anything with dozens of jobs) is `workflow_dispatch` only: no `pull_request`, `push` or `schedule` trigger, not even one path-filtered to its own file, and it is proven by one manual run after merge. Before building anything that adds many CI jobs, say how many it adds and when they fire, and wait for Tyler's go.
- **A CI job that runs real runners or large corpora is gated on its real inputs** (extend the scope step's path list in `.github/workflows/ci.yml`), and the gate fails closed.
- Before quoting any research number, check `docs/research/benchmarks-quiet-rerun.md`. Several first-reported numbers moved on the quiet re-run.
