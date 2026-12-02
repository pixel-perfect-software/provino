---
"provino": minor
"@provino/dialect-jest": minor
"@provino/config": minor
"@provino/types": minor
---

Narrow the API that semver promises ahead of 1.0. Breaking for 0.x users:

- `provino/jest` and `provino/vitest` are removed. A config names the Jest dialect with `dialect: 'jest'` and never needs the dialect value; for the name to type-check, bring the add-on's declarations into the program with `import type {} from '@provino/dialect-jest'`.
- The `dialects` config key is removed, and a config that sets it now fails with `CONFIG_UNKNOWN_KEY`. Use `dialect: 'jest'` instead.
- `provino/environment` keeps `nodeEnvironment`, `jsdomEnvironment`, `happyDomEnvironment`, their option types (and `EnvironmentOptionsMap`) and their errors. `defineEnvironment` and the authoring types (`Environment`, `EnvironmentInstance`, `EnvironmentSetupContext`, `EnvironmentRealm`, `EnvironmentScope`, `EnvironmentTeardownReport`, `Pragmas`, `ProcessObject`, `WindowIntrinsics`) are no longer exported: a config can't name a custom environment yet.
- `@provino/dialect-jest`'s `/node`, `/results`, `/runtime`, `/affected`, `/global-setup` and `/inline-snapshots` subpaths move to `/internal/*`. They are what `provino` loads from the add-on, with no API promise; import from the package root only.
- `@provino/types`, `@provino/env-node`, `@provino/env-jsdom`, `@provino/env-happy-dom` and `@provino/dialect-vitest` no longer promise a stable API (`@provino/dialect-vitest` is experimental until the Vitest dialect lands). Import the types a config or reporter needs from `provino/config` (now also `ConfigCoverage`, `ConfigResolve`, `ConfigTimeouts`, `CoverageReporterName`, `IsolationTier`, `MetricThresholds`, `PoolKind`), `provino/environment` and `provino/reporters` (now also `ReporterEvents`, `ReporterHandlers`, `RunInfo`, `RunSummary`, `RunEndReason`, `FileInfo`, `FileResult`, `FileTask`, `SuiteTask`, `TestTask`, `RuntimeEventOf`, `CoverageSummary`, `SerializedError` and the types they reach). `FileInfo`, `RunInfo`, `CoverageSummary` and `CoverageTotals` are now `@public` (their members `FileInfo.expectedMs` and `RunInfo.workers` stay `@beta`).
- `dialect: 'vitest'` is not available from a config until the Vitest dialect lands after 1.0: `provino vitest` refuses meanwhile, and `@provino/dialect-vitest` is experimental.
