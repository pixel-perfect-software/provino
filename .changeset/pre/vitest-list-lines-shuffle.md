---
"provino": patch
"@provino/dialect-vitest": patch
"@provino/orchestrator": patch
"@provino/core": patch
"@provino/types": patch
---

`provino vitest` gains `list` (with `--json`, `--json=<file>`, `--filesOnly`, `-t`, filters and `--project`), `file:line` filters and Vitest's shuffle, each held to what Vitest 5.0.5 recorded. `list` prints the tests a collect-only run finds, as Vitest does (skipped and todo tests left out, `[project]` before a named project's lines, an empty list exits 0). A `file:line` filter runs the task on that line (a describe runs everything under it); a line no task is on fails the file and none of its tests run, a path that names no test file is Vitest's "Couldn't find file" error, and a location needs `includeTaskLocation`. `--sequence.shuffle`, `--sequence.seed` and the config keys order each suite's tests and describes with Vitest's generator (before, every file of a shuffled run failed at collection), and `sequence.shuffle.files` orders the files with it. A describe given `{ shuffle: false }` keeps its order under a shuffled run, as in Vitest, and `@provino/types` exports `ShuffleItem`, the shape a shuffle reads of the nodes it reorders. Not the same as Vitest: `list` imports each file (Vitest parses it without running it), so a test whose title is built by running code is listed under its run title.
