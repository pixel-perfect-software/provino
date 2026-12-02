---
"provino": minor
"@provino/orchestrator": minor
---

`--coverage`, `--collectTests` and `--detectOpenHandles` now work with `--watch` and `--watchAll` under `provino jest` as in Jest 30.5.2, and `--coverage` and `--detectOpenHandles` (and a config's `coverage.enabled`) work under `provino run --watch`. Each run collects and reports its own coverage (with `--watch`, the changed files and what their tests import), lists its tests without running them, or reports the handles it left open.
