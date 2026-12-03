// `provino/config`: what a `provino.config.*` file and its tools type against.
export {
  ConfigError,
  type ConfigErrorCode,
  type ConfigIssue,
  defineConfig,
  formatConfigIssue,
} from '@provino/config'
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
