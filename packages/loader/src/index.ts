// @provino/loader: the module loader (Track 2). The contract (`Loader`, `FileRegistry`,
// `LoaderOptions`, `CreateLoader`) lives in @provino/types. `createProjectLoader` builds a worker's
// loader, with its resolver and transform pipeline, from the project's clone-safe settings.
export type { CoordinatorLoader } from './coordinator.ts'
export { createCoordinatorLoader } from './coordinator.ts'
export type { LoaderErrorCode } from './errors.ts'
export { LoaderError, ModuleNotFoundError, RequireEsmError } from './errors.ts'
export { resetTransformerStackFormatter } from './internal/outer-realm.ts'
export { UNCOUNTED_SCRIPT_MARKER } from './internal/records.ts'
export { installLegacySubpathFallback } from './legacy-subpath.ts'
export { createLoader } from './loader.ts'
export type {
  ProjectCoverage,
  ProjectLoaderOptions,
  ProjectTransformClient,
} from './project.ts'
export { createProjectLoader } from './project.ts'
export {
  NO_REEVALUATION,
  type ReevaluateKey,
  reevaluatesExternals,
} from './reevaluation.ts'
export { installSourceMappedStacks, type StackOptions } from './stacks.ts'
export {
  ISOLATE_PRAGMA,
  isIsolationTier,
  isolatePragmaOf,
  type NoneTierScan,
  readIsolatePragma,
  scanNoneTierFile,
  tierFor,
} from './tier.ts'
export type {
  ProjectServiceStats,
  ProjectTransformService,
  ProjectTransformServiceOptions,
} from './transform-service.ts'
export {
  createProjectTransformService,
  DEPENDENCY_FILE_NAMES,
  describeProjectTransformSetup,
  envDigest,
} from './transform-service.ts'
