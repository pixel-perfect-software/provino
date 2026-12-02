---
'provino': minor
'@provino/reporters': minor
'@provino/orchestrator': minor
---

Add the `blob` reporter and `--merge-reports [dir]`. A run (each shard of a `--shard i/n` run) writes its whole result, and its raw coverage, to `blob-report/` with `--reporter blob` (`--reporters=blob` under `provino jest`; `--blob-dir` names another directory). `--merge-reports` runs no test: it plays the shards' blobs through the chosen reporters as one run, writes the merged coverage reports and checks the thresholds, and exits as one unsharded run would. It refuses a set that is missing a shard, mixes Provino versions or runs, or holds a cut-off file. `RunInfo.shard` is now set on a sharded run.
