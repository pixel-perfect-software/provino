---
"provino": minor
"@provino/reporters": minor
"@provino/types": minor
"@provino/dialect-jest": minor
"@provino/dialect-vitest": minor
---

Settle the reporters, `run()` options and `provino run` flags ahead of 1.0 (D235). Breaking for 0.x users, each with its migration:

- The `json` reporter name is gone from `provino run` and `run()`, which refuse it with a usage error naming the one to use: write `normalized-json` (`--reporter normalized-json`, `['normalized-json', { outputFile }]`). `provino jest --json` is unchanged.
- `jsonReporter` is removed from `provino/reporters`: use `normalizedJsonReporter`.
- `colour` is `color` everywhere it is an option or a field: `DetectOptions.color`, `OutputEnvironment.color`, `TextReporterOptions.color` and `RunRequest.color`; rename the key.
- The `Style` alias is removed: use `TextStyle` (now exported from `provino/reporters`).
- The `DefaultReporterOptions` alias is removed: use `TextReporterOptions`.
- The env-var map type `Environment` of `provino/reporters` is renamed `EnvVars`; rename the import.
- `junitReporter` and `normalizedJsonReporter` of `provino/reporters` no longer take `now`, and `normalizedJsonReporter` no longer takes `env`, `ci` or `unhandledErrors`: drop them; the reporters read the clock, the machine and `CI` themselves.
- The built-in reporters of `provino/reporters` no longer take `report` (the policy slice) or the Jest-text hooks (`consoleTrace`, `failureText`, `fileNotes`, `snapshotSummary`, `closingLine`, `failureSummaryThreshold`, `seed`, `snapshotsAlways`, `summary`, `verbose`, `verboseRun`): drop them; the reporters use the neutral `report` slice.
- `RunOptions.views` is removed from `run()`: name `['provino', { tree: true, map: true }]` in `reporters` (`--tree` and `--map` on the command line are unchanged).
- `RunOptions.stdout` is a `NodeJS.WritableStream`, as `stderr` is: pass a stream, such as `process.stdout` or a `Writable`.

Added, not breaking: `provino run` takes `--reporters` as `--reporter`, and `--updateTimings`, `--mergeReports` and `--blobDir` as the kebab-case flags.
