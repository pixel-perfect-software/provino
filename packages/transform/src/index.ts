// @provino/transform: the transform pipeline (Track 3). The shared records (`TransformRecord`,
// `TransformRequest`, `Pipeline`) live in @provino/types.

export type { HostedEntry, HostedKeyParts, HostedStore } from './cache/hosted-store.ts'
export { createHostedStore, hostedKey } from './cache/hosted-store.ts'
export type { PruneResult, TransformCache } from './cache/index.ts'
export {
  createTransformCache,
  DEFAULT_CACHE_MAX_BYTES,
  hasProvinoTag,
  LOCKFILE_NAMES,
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
export { scanRequires } from './internal/imports.ts'
export type {
  CreateJestHostOptions,
  HostedSource,
  JestHost,
} from './jest-host/index.ts'
export { createJestHost } from './jest-host/index.ts'
export { envDigest } from './jest-host/keyer.ts'
export type { RemoteJestHostOptions } from './jest-host/remote-host.ts'
export { createRemoteJestHost } from './jest-host/remote-host.ts'
export type { HostService, HostServiceOptions, ServiceStats } from './jest-host/service.ts'
export { createHostService } from './jest-host/service.ts'
export type { TransformSetupState } from './jest-host/setup-state.ts'
export { describeTransformSetup } from './jest-host/setup-state.ts'
export type { TsJestMode, TsJestModeResult } from './jest-host/stand-in/index.ts'
export { readTsJestMode } from './jest-host/stand-in/index.ts'
export type { ModuleRunnerOutput } from './module-runner.ts'
export { toModuleRunner, usesModuleRunnerForm } from './module-runner.ts'
export type { CreatePipeline, PipelineJsxOptions, PipelineOptions } from './pipeline.ts'
export {
  createHostedRecordProbe,
  createPipeline,
  isPipelineFile,
  transformCodeIdentity,
} from './pipeline.ts'
