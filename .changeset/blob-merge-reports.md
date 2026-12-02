---
'provino': minor
'@provino/reporters': minor
'@provino/orchestrator': minor
'@provino/types': minor
---

Add the `blob` reporter and `--merge-reports [dir]`. A run (each shard of a `--shard i/n` run) writes its whole result, and its raw coverage, to `blob-report/` with `--reporter blob` (`--reporters=blob` under `provino jest`; `--blob-dir` names another directory). `--merge-reports` runs no test: it plays the shards' blobs through the chosen reporters as one run, writes the merged coverage reports and checks the thresholds, and exits as one unsharded run would. It refuses a set that is missing a shard, mixes Provino versions or runs (each blob records the checkout's commit, a hash of the whole run's file list and, when set, `PROVINO_BLOB_RUN_ID`), or holds a cut-off or malformed file, and a merge with coverage off of blobs that hold coverage. `--shard`, `--timings`, `--update-timings` and `--watch` are refused beside `--merge-reports` under `provino run`, `provino jest` and `run()`. `RunInfo.shard` is now set on a sharded run (with `listHash`), so the `provino` reporter's status line on a sharded run now reads `… files · shard i/n`. The blob reporter and the merge are `@provino/reporters/blob`, loaded only when used. A coverage take handed to `RunCoverageHooks.onTake` now carries a V8 module's code only the first time the run saw it.
