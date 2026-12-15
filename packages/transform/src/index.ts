// @provino/transform: the transform pipeline (Track 3). The shared records (`TransformRecord`,
// `TransformRequest`, `Pipeline`) live in @provino/types.

export type { PruneResult, TransformCache } from './cache/index.ts'
export {
  createTransformCache,
  DEFAULT_CACHE_MAX_BYTES,
  hasProvinoTag,
  lockfileHash,
  prepareCache,
  pruneCache,
  pruneCacheIfWritten,
} from './cache/index.ts'
export { refusedDefines } from './define-check.ts'
export type { TransformErrorCode, TransformParseFailure } from './errors.ts'
export { TransformError } from './errors.ts'
export { LATE_IMPORT } from './hoist/apply.ts'
export type { HoistOptions, HoistOutput } from './hoist/index.ts'
export { declaresModuleMocks, hoistMocks } from './hoist/index.ts'
export { mayHoldMockCalls } from './hoist/prefilter.ts'
export { ignoreRegExp } from './ignore-patterns.ts'
export type {
  CreateJestHostOptions,
  HostedSource,
  JestHost,
} from './jest-host/index.ts'
export { createJestHost } from './jest-host/index.ts'
export type { TsJestMode, TsJestModeResult } from './jest-host/stand-in/index.ts'
export { readTsJestMode } from './jest-host/stand-in/index.ts'
export type { ModuleRunnerOutput } from './module-runner.ts'
export { toModuleRunner, usesModuleRunnerForm } from './module-runner.ts'
export type { CreatePipeline, PipelineJsxOptions, PipelineOptions } from './pipeline.ts'
export { createPipeline, isPipelineFile, transformCodeIdentity } from './pipeline.ts'
