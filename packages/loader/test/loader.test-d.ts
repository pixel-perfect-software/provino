// The public API of @provino/loader.
import {
  type CoordinatorLoader,
  createCoordinatorLoader,
  createLoader,
  createProjectLoader,
  createProjectTransformService,
  installSourceMappedStacks,
  type LoaderError,
  type LoaderErrorCode,
  NO_REEVALUATION,
  type ProjectCoverage,
  type ProjectLoaderOptions,
  type ProjectTransformClient,
  type ProjectTransformService,
  type ReevaluateKey,
  reevaluatesExternals,
  resetTransformerStackFormatter,
  type StackOptions,
} from '@provino/loader'
import {
  buildThirdPartyGraph,
  type ClosureEdge,
  type ClosureEdges,
  type EdgeKind,
  type GraphEdge,
  type GraphEntry,
  type GraphOptions,
  importersOf,
  initLexer,
  type Scan,
  scanSource,
  type ThirdPartyGraph,
} from '@provino/loader/graph'
import type {
  CreateLoader,
  FileRegistry,
  Loader,
  ModuleId,
  ModuleMapper,
  ModulePolicy,
  SerializedLoaderConfig,
  TransformServiceClient,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

expectTypeOf(createLoader).toEqualTypeOf<CreateLoader>()
expectTypeOf(createLoader).returns.toEqualTypeOf<Loader>()
expectTypeOf<ReturnType<Loader['createFileRegistry']>>().toEqualTypeOf<FileRegistry>()
expectTypeOf<LoaderError['code']>().toEqualTypeOf<LoaderErrorCode>()
expectTypeOf<'ERR_REQUIRE_ASYNC_MODULE'>().toExtend<LoaderErrorCode>()
expectTypeOf<'LOADER_TSCONFIG_NOT_FOUND' | 'LOADER_INVALID_MAPPER'>().toExtend<LoaderErrorCode>()

declare const loader: Loader
// @ts-expect-error the process tier is a pool decision, never a registry tier
loader.createFileRegistry('/a.test.ts', { tier: 'process' })
declare const options: Parameters<CreateLoader>[0]
// @ts-expect-error not an engine
createLoader({ ...options, engine: 'jit' })
// @ts-expect-error exactOptionalPropertyTypes: conditions is omitted, not undefined
createLoader({ ...options, conditions: undefined })

// A worker's loader is built from the project's clone-safe settings, asynchronously (it loads the
// mappers' refs first).
declare const loaderConfig: SerializedLoaderConfig
declare const modulePolicy: ModulePolicy
expectTypeOf<Parameters<typeof createProjectLoader>[0]>().toEqualTypeOf<string>()
expectTypeOf<Parameters<typeof createProjectLoader>[1]>().toEqualTypeOf<SerializedLoaderConfig>()
expectTypeOf<Parameters<typeof createProjectLoader>[2]>().toEqualTypeOf<ModulePolicy>()
expectTypeOf<Parameters<typeof createProjectLoader>[3]>().toEqualTypeOf<
  ProjectLoaderOptions | undefined
>()
expectTypeOf(createProjectLoader).returns.toEqualTypeOf<Promise<Loader>>()
void createProjectLoader('/repo', loaderConfig, modulePolicy)
// @ts-expect-error a loader has no config of its own to give: the policy is the `module` slice
void createProjectLoader('/repo', loaderConfig)
// The code cache of the wrapper scripts (B23e) is asked for by mode.
expectTypeOf<ProjectLoaderOptions['codeCache']>().toEqualTypeOf<'on' | 'off' | undefined>()
void createProjectLoader('/repo', loaderConfig, modulePolicy, { codeCache: 'on' })
// @ts-expect-error a mode is `'on'` or `'off'`
void createProjectLoader('/repo', loaderConfig, modulePolicy, { codeCache: true })
expectTypeOf<Parameters<CreateLoader>[0]['codeCache']>().toEqualTypeOf<string | null | undefined>()
declare const mapperObject: ModuleMapper
// @ts-expect-error the config is the serialized one, so a mapper is a ref and not an object
const badMappers: SerializedLoaderConfig = { ...loaderConfig, mappers: [mapperObject] }
void badMappers

// `invalidate` is on every file registry.
declare const registry: FileRegistry
registry.invalidate('./setup.ts')
registry.invalidate('./setup.ts', '/repo/a.ts' as ModuleId)
// @ts-expect-error the parent is a branded ModuleId
registry.invalidate('./setup.ts', '/repo/a.ts')

// The node_modules graph is its own subpath entry (D52): nothing of it is on the root.
declare const graphOptions: GraphOptions
expectTypeOf(buildThirdPartyGraph).parameters.toEqualTypeOf<[options: GraphOptions]>()
expectTypeOf(buildThirdPartyGraph).returns.toEqualTypeOf<ThirdPartyGraph>()
expectTypeOf(importersOf).returns.toEqualTypeOf<readonly string[]>()
expectTypeOf(importersOf).parameter(1).toEqualTypeOf<string | readonly string[]>()
expectTypeOf(initLexer).returns.toEqualTypeOf<Promise<void>>()
expectTypeOf(scanSource).returns.toEqualTypeOf<Scan>()
expectTypeOf<GraphEdge['kind']>().toEqualTypeOf<EdgeKind>()
expectTypeOf<GraphEdge['target']>().toEqualTypeOf<string | null>()
const graph = buildThirdPartyGraph(graphOptions)
expectTypeOf(graph.reachable('/a.js')).toEqualTypeOf<readonly GraphEntry[]>()
expectTypeOf(graph.edgesOf('/a.js')).toEqualTypeOf<ClosureEdges>()
expectTypeOf<ClosureEdges['edges']>().toEqualTypeOf<readonly ClosureEdge[]>()
expectTypeOf<ClosureEdge['importer']>().toEqualTypeOf<string>()
expectTypeOf<GraphOptions['lockfileHash']>().toEqualTypeOf<string | null | undefined>()
// @ts-expect-error a closure's edges are read, not set
graph.edgesOf('/a.js').dynamic = true
// @ts-expect-error the graph's size is read, not set
graph.size = 1
// @ts-expect-error exactOptionalPropertyTypes: no cache is `null` or omitted
buildThirdPartyGraph({ ...graphOptions, cacheDir: undefined })
// @ts-expect-error a graph needs the worker's resolver
buildThirdPartyGraph({ root: '/repo' })
// @ts-expect-error importersOf takes the graph first
importersOf('/a.js', graph)

// The coordinator-mode loader (U5): the same settings as a worker's, a module imported by its
// absolute path.
expectTypeOf<Parameters<typeof createCoordinatorLoader>[0]>().toEqualTypeOf<string>()
expectTypeOf<
  Parameters<typeof createCoordinatorLoader>[1]
>().toEqualTypeOf<SerializedLoaderConfig>()
expectTypeOf<Parameters<typeof createCoordinatorLoader>[2]>().toEqualTypeOf<ModulePolicy>()
expectTypeOf<Parameters<typeof createCoordinatorLoader>[3]>().toEqualTypeOf<
  | {
      readonly coverage?: ProjectCoverage
      readonly realm?: 'test' | 'runner'
      readonly transformClient?: ProjectTransformClient | undefined
    }
  | undefined
>()
// The transform service's client: the service answers, and where it puts what it made is a path.
expectTypeOf<ProjectTransformClient['client']>().toEqualTypeOf<TransformServiceClient>()
expectTypeOf<ProjectTransformClient['hostedDir']>().toEqualTypeOf<string | undefined>()
// @ts-expect-error a transform client needs the client that asks the service
void createCoordinatorLoader('/repo', loaderConfig, modulePolicy, { transformClient: {} })
expectTypeOf(createProjectTransformService).returns.toEqualTypeOf<
  Promise<ProjectTransformService | null>
>()
// @ts-expect-error the walk needs the files in the order they will be asked for
void createProjectTransformService('/repo', loaderConfig, { hostedDir: '/cache' })
// A service of a pool that only answers requests, and hears of its demotions.
void createProjectTransformService('/repo', loaderConfig, {
  hostedDir: '/cache',
  priority: [],
  prefetch: false,
  onDemote: (rule: number) => void rule,
})
declare const projectService: ProjectTransformService
expectTypeOf(projectService.demote).parameters.toEqualTypeOf<[rules: readonly number[]]>()
// @ts-expect-error a rule is named by its index
projectService.demote(['babel-jest'])
// Where what a loader loads runs: a worker's environment loader is the test's realm.
void createCoordinatorLoader('/repo', loaderConfig, modulePolicy, { realm: 'test' })
// @ts-expect-error a realm is 'test' or 'runner'
void createCoordinatorLoader('/repo', loaderConfig, modulePolicy, { realm: 'worker' })
expectTypeOf<ProjectLoaderOptions['realm']>().toEqualTypeOf<'test' | 'runner' | undefined>()
expectTypeOf(resetTransformerStackFormatter).parameters.toEqualTypeOf<[installed: unknown]>()
expectTypeOf(resetTransformerStackFormatter).returns.toEqualTypeOf<void>()
expectTypeOf(createCoordinatorLoader).returns.toEqualTypeOf<Promise<CoordinatorLoader>>()
declare const coordinator: CoordinatorLoader
expectTypeOf(coordinator.import<{ default: () => void }>('/setup.ts')).toEqualTypeOf<
  Promise<{ default: () => void }>
>()
expectTypeOf(coordinator.import('/setup.ts')).toEqualTypeOf<Promise<unknown>>()
expectTypeOf(coordinator.dispose()).toEqualTypeOf<void>()
// @ts-expect-error what a file loaded is a worker's file registry's to report, not the coordinator's
coordinator.loadedModules()
// @ts-expect-error a coordinator loader has no file registry or mocks: it imports files
coordinator.createFileRegistry('/setup.ts', { tier: 'none' })
// @ts-expect-error the file is an absolute path string
void coordinator.import(1)
// @ts-expect-error the policy is the `module` slice, never the whole policy
void createCoordinatorLoader('/repo', loaderConfig)

// B23f: the reevaluate keys, one predicate over them and one override naming every one.
expectTypeOf<ReevaluateKey>().toEqualTypeOf<
  'reevaluateHookingExternals' | 'reevaluatePatchingExternals'
>()
expectTypeOf(NO_REEVALUATION).toEqualTypeOf<{ readonly [K in ReevaluateKey]: false }>()
expectTypeOf(reevaluatesExternals).returns.toEqualTypeOf<boolean>()
expectTypeOf(reevaluatesExternals).toBeCallableWith({
  reevaluateHookingExternals: true,
  reevaluatePatchingExternals: false,
})
// @ts-expect-error every reevaluate key is required
reevaluatesExternals({ reevaluateHookingExternals: true })
export const _on: typeof NO_REEVALUATION = {
  // @ts-expect-error the override sets each key to false, never true
  reevaluateHookingExternals: true,
  reevaluatePatchingExternals: false,
}

// The stack formatter: the runner's own files (`ModulePolicy.stackRunnerFrames`).
expectTypeOf<StackOptions['runnerFile']>().toEqualTypeOf<((file: string) => boolean) | undefined>()
expectTypeOf(installSourceMappedStacks).returns.toEqualTypeOf<() => void>()
// @ts-expect-error a file's answer is a boolean
const wordy: StackOptions = { runnerFile: (file: string) => file }
void wordy
// The header above the frames (`ModulePolicy.stackHeader`).
expectTypeOf<StackOptions['header']>().toEqualTypeOf<'name-message' | 'engine' | undefined>()
// @ts-expect-error the header is Jest's or the engine's
const v8Header: StackOptions = { header: 'v8' }
void v8Header
