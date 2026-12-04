---
"provino": minor
"@provino/orchestrator": minor
---

`--coverage`, `--collectTests` and `--detectOpenHandles` now work with `--watch` and `--watchAll` under `provino jest` as in Jest 30.5.2: each run collects and reports its own coverage (with `--watch`, the changed files and what their tests import) or lists its tests without running them, and `--detectOpenHandles` runs the files in band and prints no handle report, as Jest does under watch. `--coverage` and `--detectOpenHandles` (and a config's `coverage.enabled`) work under `provino run --watch`: a run of every file reports every file the coverage `include` globs match, a rerun of the files a change reached reports and checks its thresholds against the files its tests loaded, and each run prints the handles it left open.
