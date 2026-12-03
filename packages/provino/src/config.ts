// `provino/config`: what a `provino.config.*` file and its tools type against.
// No `ConfigError` (D236): nothing public throws it; `run()` prints a config error and exits 2.
export { defineConfig } from '@provino/config'
// The types a config is written against, so a user needs no `@provino/types` (D234).
export type {
  BaseConfig,
  BuiltinEnvironmentName,
  ConfigCoverage,
  ConfigEnv,
  ConfigIsolationTier as IsolationTier,
  ConfigResolve,
  ConfigTimeouts,
  CoverageReporterName,
  DialectKeys,
  DialectRegistry,
  MetricThresholds,
  PoolKind,
  ProjectConfig,
  ProvinoConfig,
  ProvinoConfigInput,
  ReservedConfigKey,
} from '@provino/types'
