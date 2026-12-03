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
  ConfigCoverage,
  ConfigEnv,
  ConfigResolve,
  ConfigTimeouts,
  CoverageReporterName,
  DialectKeys,
  DialectRegistry,
  IsolationTier,
  MetricThresholds,
  PluginKeys,
  PluginRegistry,
  PoolKind,
  ProjectConfig,
  ProvinoConfig,
  ProvinoConfigInput,
  ReservedConfigKey,
} from '@provino/types'
