// U1: the worker's runtime (B10). It assembles what the other packages built, in the order their
// docs prescribe, behind `startWorker`'s `WorkerRunner`:
//   start (once)   `bootWorker` (the first project's config, read once → an outer worker's slots set
//                  aside → the worker number → the timer wrappers of a worker that shares its
//                  process → the subpath hook), then `bootProject` for the first project
//   boot           per project: behaviour loader + project loader → expect (state source, registry,
//                  slot, table, `createExpect`) → core (its error listeners take over) → lazy
//                  runtime (the slot) → environment `prepare` → the dialect's globals factory →
//                  registry snapshot (last, so a matcher the factory adds is part of the baseline a
//                  file's restore returns to)
//   runFile        back-pressure → mock registry (new per file; one per worker under `none`) →
//                  file registry, with the file's module-mock registry and the per-module
//                  bindings → environment `setup` → globals → expect state → core (setup files,
//                  then the test file, imported inside collection) → teardown, which disposes the
//                  module-mock registry and then the mock registry first, while the environment is
//                  still alive, so a spy on a global is restored before the next file sees it
//   stop           each project in the reverse of the order it booted (the process error
//                  listeners → the worker's mock registry (isolation `none`) → core's worker
//                  teardowns → the worker environment → loader → the matcher slot), then the
//                  worker's own pieces: the timer wrappers → the lifetime signal → the worker number
//                  → the subpath hook → the slots an outer worker in this process held
// Inside another worker's process, `bootWorker` sets the outer slots aside and each project's
// listeners stand in for the outer ones: `process-globals.ts`.
// At the `realm` tier one worker serves every project of its dialect (D300): each project but the
// first boots on its first file (`FileContext.bootProject`, which the worker kept from the `run`
// message that carried it), and before each file the worker puts that file's project's
// process-wide pieces on (`activate`: the `PROCESS_SLOTS`, the stack formatter, the process error
// listeners). While a project boots the last project's error listeners stay on until its runtime
// exists, and a project whose boot fails fails only its own files, with the last healthy project
// listening. Below `realm` a failed boot fails `start`.
// The fake clock (T4.9) is per file, on the environment's global; the mock cleanup between tests
// (T4.10) is core's `onBeforeTryTask`; uncaught exceptions and rejections reach core through
// `captureProcessErrors` (T5.11).
// An environment's teardown may report globals it could not remove (D22): that is a `console`
// warning and, for a file, `leakedGlobals` on its outcome; it is never a failure.
// The environment and the globals come in by ref, never by import: this node knows no dialect and
// no environment package.
import { AsyncLocalStorage } from 'node:async_hooks'
import process from 'node:process'
import { clearImmediate as nodeClearImmediate, setImmediate as nodeSetImmediate } from 'node:timers'
import { createRuntime, currentTest, type Runtime } from '@provino/core'
import {
  createEndOfTest,
  createExpect,
  createMatcherRegistry,
  createStateSource,
  ExpectError,
  installMatchersSlot,
  type RegistrySnapshot,
  type SlotHandle,
  type StateSource,
  snapshotRegistry,
} from '@provino/expect'
import { createLazyRuntime, installLazyRuntime } from '@provino/lazy'
import {
  createCoordinatorLoader,
  createProjectLoader,
  installLegacySubpathFallback,
  installSourceMappedStacks,
  type ProjectCoverage,
  type ProjectTransformClient,
  reevaluatesExternals,
  resetTransformerStackFormatter,
  UNCOUNTED_SCRIPT_MARKER,
} from '@provino/loader'
import {
  createMockRegistry,
  createModuleMockRegistry,
  createRootMockIndex,
  type MockRegistry,
  type RootMockIndex,
} from '@provino/mock'
import { createBehaviourLoader } from '@provino/policy'
import {
  openFileSnapshots,
  SnapshotError,
  type SnapshotLifecycle,
  type SnapshotState,
} from '@provino/snapshot/runtime'
import { createFakeClock, type FakeClock, type FakeTimersConfig } from '@provino/timers'
import type {
  CoverageCollector,
  EnvironmentInstance,
  EnvironmentRef,
  EnvironmentResolver,
  EnvironmentScope,
  EventSink,
  FileJob,
  FileRealmEnvironment,
  FileRegistry,
  GlobalsHost,
  JsonValue,
  Loader,
  ModuleId,
  ModuleMockRegistry,
  ModuleMocksFactory,
  ModuleScopeValues,
  Policy,
  Pragmas,
  RawCoverage,
  ResolveSnapshotPath,
  RuntimeEvent,
  SerializedCoverageConfig,
  SerializedProjectConfig,
  SnapshotFileReport,
  SnapshotKey,
  SnapshotKeyToTestName,
  SnapshotPlugin,
  SnapshotPrinter,
  SnapshotResolverFactory,
  SnapshotViewFactory,
  TaskId,
  WorkerEvent,
  WorkerProject,
} from '@provino/types'
import { WorkerError } from '../errors.ts'
import { parseProjectConfig } from '../internal/runtime/config.ts'
import {
  docblockEnvironmentError,
  type PreparedEnvironment,
  type ProjectModules,
  prepareEnvironment,
  projectModules,
  setupEnvironment,
} from '../internal/runtime/environment.ts'
import {
  adoptingGlobals,
  type GlobalBaseline,
  readGlobalBaseline,
  watchPerFileGlobals,
} from '../internal/runtime/external-probe.ts'
import {
  type FileWork,
  type FileWorkTracking,
  installFileWorkTracking,
  settleFileWork,
} from '../internal/runtime/file-work.ts'
import { installGlobals, installSymbolGlobals, splitGlobals } from '../internal/runtime/globals.ts'
import { lazyReportSink } from '../internal/runtime/lazy-sink.ts'
import {
  createLeakCheck,
  fileLeakEvent,
  heapUsedBytes,
  leakedGlobalsOf,
  workerLeakEvent,
} from '../internal/runtime/leaks.ts'
import { drainNodeImmediates } from '../internal/runtime/node-immediates.ts'
import { pragmaValue, readFilePragmas } from '../internal/runtime/pragmas.ts'
import {
  listenInPlaceOfOuter,
  markSlotsStopped,
  putSlots,
  removeSlots,
  restoreDescriptor,
  type SlotDescriptors,
  setAsideOuterSlots,
  setStackTraceLimit,
  slotDescriptorsOf,
  slotsCopier,
  slotValues,
} from '../internal/runtime/process-globals.ts'
import {
  enterFileRealm,
  type FileRealmListener,
  type FileTier,
  fileGlobalReader,
  newRealmContext,
  type RealmContext,
  readRealmContext,
  readRealmIntrinsics,
  realmOf,
  tellFileRealm,
} from '../internal/runtime/realm.ts'
import { isRunnerFile } from '../internal/runtime/runner-files.ts'
import { createSharedStateCheck, type SharedStateCheck } from '../internal/runtime/shared-state.ts'
import { assertionCountSink } from '../internal/runtime/sink.ts'
import { fileTierOf } from '../internal/runtime/tier.ts'
import { setWorkerNumber } from '../internal/worker-number.ts'
import type { FileContext, FileOutcome, WorkerContext, WorkerRunner } from '../start.ts'
import type { TransformChannels } from '../transform-client.ts'

/** The loader option for a project's transform client, if it has one. */
function transformClientOption(client: ProjectTransformClient | undefined): {
  readonly transformClient?: ProjectTransformClient
} {
  return client === undefined ? {} : { transformClient: client }
}

/**
 * The pieces of one project of the worker. `boot` fills them in as it goes, so `stop` can undo a
 * project whose boot threw half-way; a project is booted once `isBooted` says every one it builds
 * is there. A worker serves one project, or, at the `realm` tier, every project of its dialect,
 * each booted on its first file (D300). What the worker installs once for all of them is
 * `ProcessParts`, which `bootWorker` builds whole.
 */
interface Booted {
  /** The matcher slot expect installed. */
  slot: SlotHandle
  loader: Loader
  runtime: Runtime
  source: StateSource
  snapshot: RegistrySnapshot
  /** The environment, loaded and prepared. */
  environment: PreparedEnvironment
  /**
   * What every environment's `prepare` is given to load a project module (a custom environment
   * class) through the project's transform; its loader is made on first use.
   */
  environmentModules: ProjectModules
  /**
   * The dialect's globals, built once and split by `core.globalsBeforeSetupFiles`: `before` is
   * installed before the file's `setupFiles`, `after` once they ran. `undefined` when none are
   * injected.
   */
  globals:
    | {
        readonly before: Readonly<Record<string, unknown>>
        readonly after: Readonly<Record<string, unknown>>
      }
    | undefined
  /** The project's `globals` values (Jest), copied onto each file's global before anything runs. */
  globalValues: Readonly<Record<string, JsonValue>> | undefined
  /** The project's values under registered symbols (`Symbol.for(key)`), defined beside `globalValues`. */
  globalSymbolValues: Readonly<Record<string, JsonValue>> | undefined
  /** The project's fake-timer defaults (Jest's `fakeTimers`), what every clock install is layered over. */
  fakeTimers: Readonly<Record<string, JsonValue>> | undefined
  /**
   * The policy's `timers.legacy` over the worker's globals host, for each file's clock: bound to
   * the file's environment global, it makes the legacy fake timers `legacyFakeTimers: true`
   * installs. Undefined when the policy has none.
   */
  legacyTimers: ((env: object) => () => FakeClock) | undefined
  /** The run's seed when the run is randomized (Jest's `--randomize`): every file shuffles with it. */
  shuffleSeed: number | undefined
  /**
   * The dialect's resolver for a file's environment pragma, with the project's own environment
   * ref it builds on, its root and the environments prepared so far: one per kind per worker,
   * made the first time a file names it (R4). `requested` is the same by what a docblock asked
   * for (name and options), so a second file with the same pragma neither resolves nor hashes the
   * ref again.
   */
  pragmaEnvironments:
    | {
        readonly resolve: EnvironmentResolver
        readonly base: EnvironmentRef
        readonly rootDir: string
        readonly prepared: Map<string, PreparedEnvironment>
        readonly requested: Map<string, PreparedEnvironment>
      }
    | undefined
  /** The file registry tier: `process` is the pool's business and runs as `registry`. */
  tier: FileTier
  /**
   * Whether the worker notes a window file's one-shot work (`orchestrator.windowFileWork:
   * 'drain-then-cancel'` and isolation not `none`, `file-work.ts`): the wrappers go on at its
   * first window file. False with the key off and under `none`.
   */
  tracksWindowWork: boolean
  /**
   * How long an environment instance lives: `worker` for isolation `none` (nothing is isolated, so
   * the environment, the globals and the registry last as long as the worker), `file` otherwise.
   */
  scope: EnvironmentScope
  /**
   * The instance of a worker-scoped environment and the kind it was prepared from. It is kept for
   * as long as the files that follow want the same kind, and torn down when one wants another (a
   * docblock); `stop` tears the last one down.
   */
  workerEnvironment:
    | {
        readonly instance: EnvironmentInstance
        readonly name: string
        readonly prepared: PreparedEnvironment
      }
    | undefined
  /** The mock registry of a worker-scoped run (isolation `none`); `stop` disposes it. */
  workerMocks: MockRegistry | undefined
  /**
   * Isolation `none` only: what one file leaves in the shared global and modules that the next
   * starts with, a warning (B29b, `shared-state.ts`). `undefined` under every other tier.
   */
  sharedState: SharedStateCheck | undefined
  /** What each file's module-mock registry is built from (B13c). */
  modules: ModuleMocking
  /** The dialect's per-module bindings, built once from its factory; `undefined` for none. */
  moduleScope: ModuleScopeValues | undefined
  /**
   * Puts the process listeners core charges errors from on (`captureProcessErrors`) and returns
   * what takes them off: on while one of the project's files runs, or it boots.
   */
  listen: (() => () => void) | undefined
  /** Takes the lazy runtime out of its slot (`installLazyRuntime`). */
  uninstallLazy: (() => void) | undefined
  /** The slot values this project installed, taken when its boot ends: `stop` and `abandon` mark them stopped. */
  ownSlots: readonly unknown[]
  /** Those slots with their descriptors: what goes back on the global when the project's file runs. */
  slots: SlotDescriptors
  /**
   * `Error.prepareStackTrace`'s descriptor once the project's source-mapped formatter is on (an
   * accessor of its own), put back when the project's file runs; `undefined` before it is.
   */
  formatterDescriptor: PropertyDescriptor | undefined
  /** What the dialect asked to hear of each `realm` file's global (`RuntimeGlobalsHost.onFileRealm`). */
  fileRealmListeners: FileRealmListener[]
  /** Puts the project's slots on a `realm` file's global: made at its first such file. */
  copySlots: ((target: object) => void) | undefined
  /**
   * The global as the worker found it, for D127's probe (`undefined` when the policy doesn't watch
   * reads at an external's load), with what the project's once-only steps installed taken in
   * (`adoptingGlobals`: each environment's `prepare`, the dialect's boot factories).
   */
  globalBaseline: GlobalBaseline | undefined
  /**
   * Disposes the module scope's function when the factory made it disposable (the native runtime's
   * takes its API slot out of the global), so an inline pool leaves nothing for the next run.
   */
  disposeModuleScope: (() => void) | undefined
  /** Puts back the `Error.prepareStackTrace` the worker found (`installSourceMappedStacks`). */
  unmapStacks: (() => void) | undefined
  /** The worker's own stack formatter, as `Error.prepareStackTrace` read once it was installed. */
  stackFormatter: unknown
  /** Puts back the process's `Error.stackTraceLimit` (`setStackTraceLimit`), when the policy set one. */
  restoreTraceLimit: (() => void) | undefined
  /** What every file's snapshot state is built from: the policy's behaviours, loaded once. */
  snapshots: SnapshotBehaviours
  /** The worker's coverage collector, when the project asks for coverage (B23b, T8.8). */
  coverage: WorkerCoverage | undefined
}

/**
 * What the worker installs once for every project it serves: what it set aside of an outer worker
 * in this process, its number, the resolve hook for a shared external's own imports, the timer
 * wrappers of a window file, and its tier.
 */
interface ProcessParts {
  /**
   * Puts back the process-global slots an outer worker in this process held when this one booted
   * (`setAsideOuterSlots`); `undefined` for a worker alone in its process.
   */
  readonly restoreOuterSlots: (() => void) | undefined
  /** What the slots held once the outer ones were set aside: none of it is this worker's. */
  readonly slotsFound: readonly unknown[]
  /** `Error.prepareStackTrace`'s descriptor before any project's formatter went on. */
  readonly baseFormatter: PropertyDescriptor | undefined
  /** Puts back what the policy's `workerIdVariable` held in the worker's `process.env` before boot. */
  readonly restoreWorkerNumber: (() => void) | undefined
  /** Removes the worker's resolve hook for a shared external's own imports (`installLegacySubpathFallback`). */
  readonly unhookSubpaths: (() => void) | undefined
  /**
   * The wrappers that note a window file's one-shot work, once the worker's first window file has
   * put them on the global (`installWindowWork`), or its boot in a process it shares
   * (`WorkerInit.sharesProcess`); `undefined` until then, and in a worker that never runs a window.
   */
  fileWork: FileWorkTracking | undefined
  /** The file registry tier, the worker's for every project: `process` is the pool's business. */
  readonly tier: FileTier
  /** The identity of the project the worker started with: a file that names none is its. */
  readonly initIdentity: string
}

/** One project of the worker: its pieces, and why its boot failed, when it did. */
interface ProjectEntry {
  readonly parts: Partial<Booted>
  failure: { readonly error: unknown } | undefined
}

/** A worker's coverage: its provider's collector, and what the loader needs to instrument. */
interface WorkerCoverage {
  readonly provider: SerializedCoverageConfig['provider']
  readonly collector: CoverageCollector
  /** Istanbul only: the instrumenter and the filter the project loader is built with. */
  readonly project: ProjectCoverage | undefined
}

/**
 * Loads the coverage runtime and starts the provider, when the project asks for coverage: nothing
 * of `@provino/coverage` is imported otherwise. V8's profiler starts here, before the project's
 * loader is made, and `loader` is read only when a take happens.
 */
async function startCoverage(
  config: SerializedCoverageConfig | undefined,
  policy: Policy,
  workerId: number,
  loader: () => Loader | undefined,
  known: readonly string[],
): Promise<WorkerCoverage | undefined> {
  if (config === undefined) return undefined
  const runtime = await import('@provino/coverage/runtime')
  const include = runtime.createCoverageFilter(config)
  if (config.provider === 'v8') {
    const collector = runtime.createV8Collector({
      workerId,
      loader: {
        compiledModule: (url) => loader()?.compiledModule?.(url) ?? null,
      },
      include,
      callCount: policy.coverage.v8HitCounts,
      known: new Set(known),
      // An environment's own load of a project file (a second script under the same URL) counts
      // for no test, as Jest counts nothing its environment runs.
      uncountedMarker: UNCOUNTED_SCRIPT_MARKER,
    })
    await collector.start()
    return { provider: 'v8', collector, project: undefined }
  }
  const variable = policy.coverage.istanbulVariable
  const { istanbulInstrumenter } = await runtime.loadInstrumenter()
  return {
    provider: 'istanbul',
    collector: runtime.createIstanbulCollector({ workerId, variable }),
    project: {
      instrumenter: istanbulInstrumenter({ coverageVariable: variable }),
      shouldInstrument: include,
    },
  }
}

/** Takes the collector's coverage and sends it to the coordinator as a `coverage` event. */
async function sendCoverage(
  collector: CoverageCollector,
  sink: { emit(event: WorkerEvent): void },
  fileId: TaskId | null,
  testFile?: string,
  global?: object,
): Promise<void> {
  const raw: RawCoverage = await collector.take(testFile, global)
  if (raw.kind === 'istanbul' && Object.keys(raw.data).length === 0) return
  sink.emit({
    type: 'coverage',
    fileId,
    payload: { type: 'json', json: JSON.stringify(raw) },
    t: performance.now(),
  })
}

/** The snapshot slice's behaviours, loaded by ref when the worker starts (B17b). */
interface SnapshotBehaviours {
  readonly key: SnapshotKey
  readonly keyToTestName: SnapshotKeyToTestName
  /** `null`: the policy names no printer. */
  readonly printer: SnapshotPrinter | null
  /** `null`: the default layout beside the test file. */
  readonly resolvePath: ResolveSnapshotPath | null
  /** `snapshot.contextView`: what a matcher sees as `this.snapshotState`; `null` for the state. */
  readonly contextView: SnapshotViewFactory | null
  /**
   * The test attempt running now, as the snapshot matchers' state names it: what a snapshot taken
   * through the view is recorded against.
   */
  readonly currentTestId: () => string | undefined
  /** The project's own resolver module (`SerializedProjectConfig.snapshotResolver`), if any. */
  readonly customResolver?: {
    readonly module: string
    /** `null`: the policy has no `resolverFactory`, and the project is refused. */
    readonly factory: SnapshotResolverFactory | null
  }
}

/**
 * Where a file's snapshots go: the policy's resolver or layout, or the project's own resolver
 * module, imported through the file's registry so the project's transform applies (Jest's
 * `createTranspilingRequire`) and handed to `snapshot.resolverFactory`, which checks it.
 */
async function snapshotPaths(
  snapshots: SnapshotBehaviours,
  registry: { import(path: string): Promise<unknown> },
  extension: string,
): Promise<ResolveSnapshotPath | null> {
  const custom = snapshots.customResolver
  if (custom === undefined) return snapshots.resolvePath
  if (custom.factory === null) {
    throw new SnapshotError(
      'SNAPSHOT_NO_RESOLVER',
      `The project names a snapshot resolver (${custom.module}), and its dialect has no way to load one (\`snapshot.resolverFactory\`)`,
    )
  }
  const resolver = custom.factory(await registry.import(custom.module), extension)
  return (testPath) => resolver.resolveSnapshotPath(testPath)
}

/** What every file's module-mock registry shares: the policy slices, the roots and the root mocks. */
interface ModuleMocking {
  readonly policy: Policy
  readonly roots: readonly string[]
  readonly extensions: readonly string[]
  /** The root `__mocks__` trees, listed once per worker (B13c Gap 8). */
  readonly rootMocks: RootMockIndex
}

/** The pieces `boot` builds. `globals`, `moduleScope` and `workerEnvironment` may stay `undefined`. */
const BUILT = [
  'fileRealmListeners',
  'slot',
  'loader',
  'runtime',
  'source',
  'snapshot',
  'environment',
  'tier',
  'scope',
  'modules',
  'snapshots',
] as const satisfies readonly (keyof Booted)[]

/**
 * The file's registry and its module-mock registry, built by the loader's call with the loader's
 * own `loadActual` and resolver; the module-mock registry needs the mock slice and `forMocks`,
 * which the loader never reads. Module-level on purpose: a closure made inside `runFile` would
 * share its context, and so keep the file's registry and environment alive.
 */
function openRegistries(
  worker: Booted,
  job: FileJob,
  forMocks: MockRegistry,
  fileProcess?: FileProcess,
  realmContext?: RealmContext,
): { registry: FileRegistry; moduleMocks: ModuleMockRegistry; pragmas: Pragmas } {
  // The file's bytes are read once: its docblock here, and the loader evaluates this text.
  const { pragmas, source } = readFilePragmas(job.file)
  const built: { moduleMocks?: ModuleMockRegistry } = {}
  const buildModuleMocks: ModuleMocksFactory = (loaderContext) => {
    const { policy, roots, extensions, rootMocks } = worker.modules
    built.moduleMocks = createModuleMockRegistry({
      policy: policy.module,
      mockPolicy: policy.mock,
      mocks: forMocks,
      resolver: loaderContext.resolver,
      roots,
      extensions,
      conditions: loaderContext.conditions,
      loadActual: loaderContext.loadActual,
      rootMocks,
      // At the `realm` tier an automock is made of the file's own built-ins, as jest-mock's
      // `ModuleMocker` is given the environment's global.
      ...(realmContext === undefined ? {} : { intrinsics: readRealmIntrinsics(realmContext) }),
    })
    return built.moduleMocks
  }
  const opened = worker.loader.createFileRegistry(job.file, {
    tier: worker.tier,
    moduleMocks: buildModuleMocks,
    ...(source === undefined ? {} : { entrySource: source }),
    ...(worker.moduleScope === undefined ? {} : { moduleScope: worker.moduleScope }),
    ...(fileProcess === undefined ? {} : { fileProcess: readFileProcess(fileProcess) }),
    ...(realmContext === undefined ? {} : { context: readRealmContext(realmContext) }),
  })
  if (built.moduleMocks === undefined) {
    opened.dispose()
    throw new WorkerError('ORCH_NOT_STARTED', 'The loader built no module-mock registry')
  }
  return { registry: opened, moduleMocks: built.moduleMocks, pragmas }
}

const noop = (): void => {}

/**
 * The file's own `process` under `orchestrator.processObject: 'per-file'`: empty until its
 * environment has installed the copy on the global, which the runner then notes here for the
 * loader to serve as the builtin `process` (`FileRegistryOptions.fileProcess`).
 */
interface FileProcess {
  value: object | undefined
}

/**
 * The `process` the file's environment installed on the global, when it is not the worker's own
 * (an environment that installs no copy leaves the builtin the worker's).
 */
function installedProcess(global: object): object | undefined {
  const installed: unknown = Reflect.get(global, 'process')
  return installed !== process && typeof installed === 'object' && installed !== null
    ? installed
    : undefined
}

/** The loader's reader of `holder`. Module-level, as `openRegistries` is, so it keeps only the holder. */
function readFileProcess(holder: FileProcess): () => object | undefined {
  return () => holder.value
}

/** The slot values installed since `found` was taken (none when boot never began). */
function ownSlotValues(found: readonly unknown[] | undefined): readonly unknown[] {
  if (found === undefined) return []
  return slotValues().filter((value, at) => value !== undefined && value !== found[at])
}

/**
 * What a file scope holds after `--detectLeaks` let go of the file's own: fresh registries, a
 * clock and a no-op for the late globals, all disposed as the file's are after its teardown, so a
 * callback the file left behind meets the same thing with or without the flag. Module-level, as
 * `openRegistries` is, so it keeps nothing of the file alive.
 */
function disposedScope(
  worker: Booted,
  job: FileJob,
): Pick<FileScope, 'registry' | 'mocks' | 'moduleMocks' | 'installLateGlobals' | 'clock'> {
  const mocks = createMockRegistry()
  // Never evaluated: a `realm` stand-in gets an empty context, so a late load is refused.
  const { registry, moduleMocks } = openRegistries(
    worker,
    job,
    mocks,
    undefined,
    newRealmContext(worker.tier),
  )
  moduleMocks.dispose()
  mocks.dispose()
  registry.dispose()
  // The worker's own timers on a scratch global: nothing of the file's environment.
  const clock = createFakeClock(
    {
      Date,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      setImmediate: nodeSetImmediate,
      clearImmediate: nodeClearImmediate,
      performance,
    },
    worker.modules.policy.timers,
    {
      bind: currentTest.bind,
      defaults: worker.fakeTimers as FakeTimersConfig | undefined,
    },
  )
  clock.dispose()
  return { registry, mocks, moduleMocks, installLateGlobals: noop, clock }
}

/**
 * Whether a worker notes a window file's one-shot work (`orchestrator.windowFileWork:
 * 'drain-then-cancel'`, `file-work.ts`): at `registry` only. Not under `none`, whose environment
 * outlives its files, and not under `realm` either: each file's window is in its own context, whose
 * `close()` ends its timers.
 */
function tracksWindowWork(policy: Policy, tier: FileTier): boolean {
  return policy.orchestrator.windowFileWork === 'drain-then-cancel' && tier === 'registry'
}

function isBooted(parts: Partial<Booted>): parts is Booted {
  return BUILT.every((key) => parts[key] !== undefined)
}

/**
 * The host the worker gives a dialect's globals factory: `GlobalsHost` with the real types of the
 * two objects it declares as `object`. A `GlobalsFactory` is bivariant in its host, so the compiler
 * does not stop this file passing the wrong `api` or `expect` through that type; building the host
 * as this type does, and a type test that this type is assignable to a dialect's own host
 * (`@provino/bench` checks the Jest dialect's), do.
 * @beta
 */
export interface RuntimeGlobalsHost extends GlobalsHost {
  /** Core's global API: `runtime.api`. */
  readonly api: Runtime['api']
  /** The worker's `expect`, from `createExpect`. */
  readonly expect: ReturnType<typeof createExpect>
  /** The mock registry of the file running now (the worker's, under isolation `none`). */
  mocks(): MockRegistry
  /** The fake clock of the file running now, on the environment's global. */
  timers(): FakeClock
  /** The policy's `core.timeouts.test`: what the Jest dialect shows as circus's `testTimeout`. */
  readonly testTimeoutMs: number
  /** Core's `runStarted`: whether the running file's run has begun. */
  runStarted(): boolean
  // `fileRealm` is `GlobalsHost`'s: present only when the worker runs its files at the `realm` tier.
  /** `GlobalsHost.onFileRealm`: the worker always takes a listener, and calls it at `realm` only. */
  onFileRealm(
    listener: (global: typeof globalThis, environment: FileRealmEnvironment) => void,
  ): void
}

/** What a file's code finds through the host: its own registries, whoever runs when it asks. */
interface FileScope {
  /**
   * The file's registries. Not `readonly`: this object is the value of an `AsyncLocalStorage`, and
   * any timer or promise made while the file ran (Node's own `clearBuffersCache` timer, say) keeps
   * the async frame, and so this object, alive for as long as it lives. `--detectLeaks` therefore
   * swaps them for disposed stand-ins once the file is over (`disposedScope`).
   */
  registry: FileRegistry
  mocks: MockRegistry
  /** The file's module-mock registry: one per file in every tier (B13c Gap 9). */
  moduleMocks: ModuleMockRegistry
  /** Installs the globals that wait for `setupFiles` (`core.globalsBeforeSetupFiles`). */
  installLateGlobals: () => void
  /** The file's fake clock, made once its environment exists. */
  clock: FakeClock | undefined
  /** True once the file's teardown has run: its environment is gone. */
  tornDown: boolean
  /** The file's environment once it is set up: whose `globalReads` the external probe hears. */
  environment: EnvironmentInstance | undefined
  /**
   * At the `realm` tier, the file's global, held weakly so it outlives the teardown that drops
   * `environment`: an assertion that fails in work the file left behind (a promise reaction, a
   * timer) still makes its error of the file's realm, as long as that work, which is the context's
   * own code, keeps the context alive. `undefined` at every other tier.
   */
  realmGlobal: WeakRef<typeof globalThis> | undefined
  /** The file's own copy of what the project was provided, made on its first read (not under `none`). */
  provided: Readonly<Record<string, unknown>> | undefined
  /**
   * The one-shot work the file queued on the worker's timers, noted while its window is up
   * (`file-work.ts`): drained and cleared before the window closes. `undefined` for a file with no
   * window, under isolation `none`, and with `orchestrator.windowFileWork` off.
   */
  work: FileWork | undefined
}

/**
 * The registries of the file whose code is running, carried along its async work. `jest` is one
 * object on a shared global, so a callback a file leaves behind (a timer, a promise) would
 * otherwise find the registries of whichever file runs when it fires. Entered around
 * `runtime.runFile`.
 *
 * Built when the module loads, never per runner (core's rule for its own store, `currentTest`);
 * sequential inline runners share it, which is fine because `run` scopes the store. The cost of a
 * second active store: about 8 ns per await on Node 24 and about 20 ns on Node 22's `async_hooks`
 * path (`local`, measured 2026-11-06; 44 to 52 ns and 182 to 202 ns per await in all). It is
 * accepted because the alternative is threading an opaque context through core's three `newStore`
 * sites for a rare edge.
 */
const fileScope = new AsyncLocalStorage<FileScope>()

/** The snapshot state and lifecycle of the file running now: what the event stream is told. */
interface OpenSnapshots {
  readonly state: SnapshotState
  readonly lifecycle: SnapshotLifecycle
}

/**
 * The text `loader` read a file from, which a frame in it is mapped back to: the one source of
 * the map it compiled the module with. `undefined` for a module it didn't compile, a map with no
 * source text, or one composed from several sources (a frame's position may then be in another).
 * Asked only for a file an inline snapshot is written into.
 *
 * Made here, not inline in the per-file run: the file's snapshot state keeps this function, and a
 * closure made there would keep the whole per-file scope (its registry and environment) reachable
 * after the file ends, which `--detectLeaks` reports as a leak.
 */
function loadedSourceOf(loader: Loader): (file: string) => string | undefined {
  return (file) => {
    const map = loader.getSourceMap(file as ModuleId)
    if (map === null || map.sources.length !== 1) return undefined
    const text = map.sourcesContent?.[0]
    return typeof text === 'string' ? text : undefined
  }
}

/** A file that checked, wrote and left no snapshot has nothing to tell the coordinator. */
function isEmptyReport(report: SnapshotFileReport): boolean {
  return (
    report.file === null &&
    !report.fileDeleted &&
    report.added + report.matched + report.unmatched + report.updated + report.unchecked === 0
  )
}

/** Hands every event to `observe` first, then on. */
function observingSink(next: EventSink, observe: (event: RuntimeEvent) => void): EventSink {
  return {
    emit(event: RuntimeEvent): void {
      observe(event)
      next.emit(event)
    },
  }
}

/** The plugin a serializer module exports: its default export when that is an object, else the module. */
function pluginOf(exported: unknown): SnapshotPlugin {
  const fallback = exported as SnapshotPlugin
  if (typeof exported !== 'object' || exported === null) return fallback
  const inner: unknown = Reflect.get(exported, 'default')
  return typeof inner === 'object' && inner !== null ? (inner as SnapshotPlugin) : fallback
}

/**
 * Runs every step, in order, whatever the earlier ones threw, and returns what they threw.
 */
async function runAll(steps: readonly (() => unknown)[]): Promise<unknown[]> {
  const errors: unknown[] = []
  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      errors.push(error)
    }
  }
  return errors
}

/** Throws the one error as it is, several as an `AggregateError`, and nothing for none. */
function rethrow(errors: readonly unknown[], message: string): void {
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, message)
}

/**
 * Waits until the packer has room for another file's events, so a worker never runs ahead of a
 * slow coordinator by more than one file. `false` when `signal` aborted first (or already had):
 * a cancelled file never starts.
 */
async function writableUnlessAborted(
  sink: { writable(): Promise<void> },
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return false
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const onAbort = (): void => resolve(false)
  signal.addEventListener('abort', onAbort, { once: true })
  void sink.writable().then(() => resolve(true))
  try {
    return await promise
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Creates the real runner behind `startWorker`: the worker runtime, one per worker. It reads the
 * project from `init.config`; a missing or malformed piece fails `start` with a coded
 * `WorkerError`, which `startWorker` charges to every file.
 * @public
 */
export function createRuntimeRunner(): WorkerRunner {
  return createRuntimeRunnerOn({})
}

/**
 * `createRuntimeRunner` for a worker that reaches the run's transform services: the worker entry
 * passes what its transport handed it.
 * @internal
 */
export function createRuntimeRunnerOn(options: {
  readonly transform?: TransformChannels | undefined
}): WorkerRunner {
  /** What the project loaders hand the loader when a project has transformers to ask the service for. */
  const transformClientFor = (
    config: SerializedProjectConfig,
  ): ProjectTransformClient | undefined =>
    options.transform === undefined || config.loader.transform === undefined
      ? undefined
      : {
          client: options.transform.client,
          // The service put its output beside the transform cache; with none, in a directory of the run.
          ...(config.loader.cacheDir === undefined && options.transform.hostedDir !== undefined
            ? { hostedDir: options.transform.hostedDir }
            : {}),
        }
  /** What the worker installed for every project, once `start` has; `stop` takes it and leaves none. */
  let processParts: ProcessParts | undefined
  /** Every project the worker booted (or tried to), in the order it did; `stop` empties it. */
  let projects = new Map<string, ProjectEntry>()
  /** The project whose slots and stack formatter are on the process now. */
  let active: Partial<Booted> | undefined
  /**
   * The project whose process error listeners are on, and what takes them off; `undefined` while
   * none are. Not always the active project's: while a project boots, and while a project whose
   * boot failed has its files failed, the last project with a runtime keeps listening.
   */
  let listening: { readonly owner: Partial<Booted>; readonly off: () => void } | undefined
  /**
   * The lifetime of the worker: what a worker-scoped environment's `signal` is. It outlives the
   * first file, whose own signal belongs to that file's run, and `stop` aborts it.
   */
  const workerLifetime = new AbortController()
  /**
   * The registries of the file running now (the same object `fileScope` holds; the mocks are the
   * worker's under `none`). The fallback for code that lost its async context, such as a callback
   * from a native addon, and for `importFile`, the globals' setup and the teardown, which run
   * outside `fileScope.run`. Do not delete it in favour of throwing on an empty store: such a
   * callback must still find the current file, or a green suite goes red.
   */
  let fallback: FileScope | undefined
  /** The snapshots of the file running now; the runtime's events pass through its lifecycle. */
  let openSnapshots: OpenSnapshots | undefined
  /**
   * Opens the file's snapshots when its collection starts (`importFile`), for a project with its
   * own snapshot resolver: loading and checking that is part of the file's run, so a resolver
   * that throws fails the file to run, as in Jest (jestAdapterInit builds it).
   */
  let openSnapshotsLater: (() => Promise<OpenSnapshots>) | undefined

  const activeScope = (): FileScope => {
    const found = fileScope.getStore() ?? fallback
    if (found === undefined) {
      throw new WorkerError('ORCH_NO_ACTIVE_FILE', 'No test file is running in this worker')
    }
    return found
  }
  const activeMocks = (): MockRegistry => activeScope().mocks
  const activeRegistry = (): FileRegistry => activeScope().registry
  const activeModuleMocks = (): ModuleMockRegistry => activeScope().moduleMocks
  const activeClock = (): FakeClock => {
    const { clock } = activeScope()
    if (clock === undefined) {
      throw new WorkerError('ORCH_NO_ACTIVE_FILE', "The file's environment is not set up yet")
    }
    return clock
  }

  /**
   * What the worker installs once, before its first project boots: the outer worker's slots set
   * aside, the worker's number, the timer wrappers of a worker that shares its process, and the
   * resolve hook for a shared external's own imports. The worker-wide values of the policy are the
   * first project's (`WorkerInit.config`).
   */
  function bootWorker(context: WorkerContext): {
    readonly worker: ProcessParts
    readonly config: SerializedProjectConfig
  } {
    // Read before anything is installed: a config that can't be read leaves nothing to undo. The
    // first project boots from this parse too.
    const config = parseProjectConfig(context.init.config)
    const { policy } = config
    // The tier first, once for the worker (`process` is the pool's business, a worker per file, and
    // its file runs as `registry`, or as `realm` in a `realm` project): no file asks again.
    const tier = fileTierOf(context.init)
    const baseFormatter = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
    // What each step undoes, should a later one throw: `stop` has no record of a half-done boot.
    const undo: (() => void)[] = []
    try {
      // First, before anything installs one: an outer worker's slots go aside until `stop`.
      const restoreOuterSlots = setAsideOuterSlots()
      if (restoreOuterSlots !== undefined) undo.push(restoreOuterSlots)
      const slotsFound = slotValues()
      // The worker's number, in the variable the policy names, before any file or setup module
      // loads. A test file's `process.env` is a copy of this one, made after.
      const numberVariable = policy.orchestrator.workerIdVariable
      const workerNumber = context.init.workerNumber
      const restoreWorkerNumber =
        numberVariable !== null && workerNumber !== undefined
          ? setWorkerNumber(numberVariable, workerNumber)
          : undefined
      if (restoreWorkerNumber !== undefined) undo.push(restoreWorkerNumber)
      // A worker in the coordinator's process shares Node's module cache with the workers before it
      // there, so a package a node project's worker loaded holds Node's own `setImmediate`: it takes
      // the wrappers now, before anything loads, and D127's baseline reads them as its own.
      const fileWork =
        tracksWindowWork(policy, tier) && context.init.sharesProcess === true
          ? installFileWorkTracking(globalThis, () => fileScope.getStore()?.work)
          : undefined
      if (fileWork !== undefined) undo.push(() => fileWork.uninstall())
      // A shared external's own subpath imports resolve as `require` would (`legacy-subpath.ts`).
      const unhookSubpaths = installLegacySubpathFallback()
      return {
        worker: {
          restoreOuterSlots,
          slotsFound,
          baseFormatter,
          restoreWorkerNumber,
          unhookSubpaths,
          fileWork,
          tier,
          initIdentity: context.init.project ?? context.init.key.project ?? '',
        },
        config,
      }
    } catch (error) {
      for (const step of undo.toReversed()) step()
      throw error
    }
  }

  /** What `start` installed for every project; `ORCH_NOT_STARTED` before it has, or after `stop`. */
  function started(): ProcessParts {
    if (processParts === undefined) {
      throw new WorkerError('ORCH_NOT_STARTED', 'The worker runtime has not started')
    }
    return processParts
  }

  /**
   * Boots one project of the worker into `parts`: its loader, `expect`, core, environment and
   * globals. The worker's first project boots as the worker starts; at the `realm` tier each other
   * project boots on its first file (`WorkerProject`), with no other project's slots, stack
   * formatter or error listeners on the process meanwhile.
   */
  async function boot(
    context: WorkerContext,
    worker: ProcessParts,
    project: WorkerProject,
    config: SerializedProjectConfig,
    parts: Partial<Booted>,
  ): Promise<void> {
    const { tier } = worker
    const realmListeners: FileRealmListener[] = []
    parts.fileRealmListeners = realmListeners
    // A SerializedPolicy is a Policy whose behaviour keys are all refs: nothing to deserialize.
    const policy: Policy = config.policy
    // With `none` nothing is isolated, so the environment lives as long as the worker.
    const scope: EnvironmentScope = tier === 'none' ? 'worker' : 'file'
    parts.tier = tier
    parts.scope = scope
    parts.tracksWindowWork = tracksWindowWork(policy, tier)
    const behaviours = createBehaviourLoader()
    parts.coverage = await startCoverage(
      config.coverage,
      policy,
      context.init.workerId,
      () => parts.loader,
      context.init.coverageModules ?? [],
    )
    parts.loader = await createProjectLoader(
      config.rootDir,
      // V8 counts the code it runs, so TypeScript is stripped in place under V8 coverage too
      // (D116): the code keeps the source's offsets, and only the module-runner rewrite has a map.
      config.coverage?.provider === 'v8' && config.loader.typescript === 'oxc'
        ? { ...config.loader, typescript: 'blank' }
        : config.loader,
      policy.module,
      {
        ...(parts.coverage?.project === undefined ? {} : { coverage: parts.coverage.project }),
        // V8's code cache of the wrapper scripts (B23e), never under coverage of either provider
        // (T3.7's `cacheModeFor`: a function restored from it reports no block ranges).
        codeCache: config.coverage === undefined ? 'on' : 'off',
        ...transformClientOption(transformClientFor(config)),
      },
    )
    // A frame in a module the loader ran is reported where it is in the file as written.
    parts.unmapStacks = installSourceMappedStacks(parts.loader, {
      frameNames: policy.module.stackFrameNames,
      // A project's own stack walk meets none of Provino's frames below its code
      // (`ModulePolicy.stackRunnerFrames`).
      ...(policy.module.stackRunnerFrames === 'hide' ? { runnerFile: isRunnerFile } : {}),
      // The line above the frames (`ModulePolicy.stackHeader`).
      header: policy.module.stackHeader,
    })
    parts.stackFormatter = Error.prepareStackTrace
    // The formatter is an accessor of the project's own: a file of another project puts its own on.
    parts.formatterDescriptor = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
    // The depth V8 captures each error's stack to (`OrchestratorPolicy.stackTraceLimit`).
    const traceLimit = policy.orchestrator.stackTraceLimit
    parts.restoreTraceLimit = traceLimit === null ? undefined : setStackTraceLimit(traceLimit)
    // D127 / P42: a shared external whose first load, while a file runs, reads a per-file global
    // is evaluated again for each later file; B23f: so is one whose load adds or replaces a key of
    // the global (`reevaluatePatchingExternals`), which the environment's restore takes away. The
    // global as the worker found it, before any environment or globals: what a file's setup
    // changed is what the watcher watches.
    const triggers = {
      reads: policy.module.reevaluateHookingExternals,
      writes: policy.module.reevaluatePatchingExternals,
    }
    // Under `realm` every evaluable external is the file's own from its first load: nothing to watch
    // or learn, and no baseline of the worker's global to read.
    if (reevaluatesExternals(policy.module) && tier !== 'realm') {
      // Only the reads compare with a baseline; writes alone take the descriptors at each window.
      const baseline: GlobalBaseline = triggers.reads ? readGlobalBaseline() : new Map()
      if (triggers.reads) parts.globalBaseline = baseline
      parts.loader.watchExternalLoads(() =>
        fallback === undefined
          ? null
          : watchPerFileGlobals(
              globalThis,
              baseline,
              triggers.reads ? fallback.environment?.globalReads : undefined,
              triggers,
            ),
      )
    }

    // B29b: under `none` what a file writes to the shared global or modules reaches the next. Not
    // under the native engine: Node's own `import()` tells no one which modules a file loaded or
    // what a package's first load wrote, so every dependency that sets up a global would be named,
    // and the advice (isolation `registry`) means nothing there; jest-light-runner, whose runs the
    // engine follows, prints nothing either.
    if (tier === 'none' && policy.module.engine !== 'native') {
      parts.sharedState = createSharedStateCheck({
        modules: parts.loader.sharedModules?.(),
        rootDir: config.rootDir,
        perFile: [...config.setupFiles, ...config.setupFilesAfterEnv],
        // Istanbul's counters go on the global as the first instrumented module loads.
        ignoreGlobals:
          config.coverage?.provider === 'istanbul' ? [policy.coverage.istanbulVariable] : [],
      })
    }
    parts.globalValues = config.globalValues
    parts.globalSymbolValues = config.globalSymbolValues
    parts.fakeTimers = config.fakeTimers
    parts.shuffleSeed = config.randomize === true ? config.seed : undefined

    // Expect, in the order its docs give: the slot exists before any matcher module loads, and
    // `createExpect` registers the table's matchers. The registry snapshot comes last (below).
    // At the `realm` tier, the global of the file running now (its environment's vm context): what
    // `expect` makes a failure's error and its state of, and what the dialect reads
    // (`RuntimeGlobalsHost.fileRealm`). Absent at every other tier, so `expect` asks nothing.
    const fileGlobal = fileGlobalReader(tier, () => fileScope.getStore() ?? fallback)
    const source = createStateSource(currentTest, {
      nameSeparator: policy.core.nameSeparator,
      expand: policy.expect.expand,
      outsideTestCounts: policy.expect.outsideTestCounts,
      lateAssertionCounts: policy.expect.lateAssertionCounts,
      ...(fileGlobal === undefined ? {} : { realm: fileGlobal }),
    })
    parts.source = source
    const registry = createMatcherRegistry()
    parts.slot = installMatchersSlot(source, registry)
    if (policy.expect.matcherTable === null) {
      throw new ExpectError(
        'EXPECT_NO_MATCHER_TABLE',
        'ExpectPolicy.matcherTable is null: the neutral matcher table is not built yet',
      )
    }
    const table = (await behaviours.load(policy.expect.matcherTable))()
    // `expect.poll` moves the file's fake clock by the interval after each wait, as Vitest does
    // (T7.8). With no file running, or no clock installed, there is none to move.
    const advanceFakeClock = (ms: number): Promise<void> | undefined => {
      const clock = (fileScope.getStore() ?? fallback)?.clock
      return clock?.isInstalled() ? clock.advanceByAsync(ms) : undefined
    }
    const expect = createExpect({
      policy: policy.expect,
      table,
      source,
      registry,
      // This package reads only its own slice, so the worker hands over the core leaf (T7.8).
      unawaited: policy.core.unawaitedAsyncAssertion,
      pollTimers: { advance: advanceFakeClock },
      ...(fileGlobal === undefined ? {} : { realm: fileGlobal }),
    })

    // Setup files run inside core's collection, so the hooks they register belong to the file.
    // Under the native engine (`module.engine: 'native'`) they are the worker's instead, as
    // jest-light-runner 0.8.2's `initialSetup` has them: imported once, while the worker's first
    // file starts, outside its collection (a hook one declares is dropped, as circus's
    // `resetState()` before each test file drops it), and a function default export is called and
    // awaited (`cli/light-runner-setup-files`). One that throws fails the file, and the next file
    // sets the worker up again from the first setup file, calling every default export again, as
    // `run` calls `initialSetup` again while its `projectState` is unset
    // (`cli/light-runner-setup-throws`). A snapshot serializer the setup files add
    // (`expect.addSnapshotSerializer`) is the worker's too: the light runner keeps the list its
    // setup left (`projectSnapshotSerializers`) for every file, so it is added again to each later
    // file's state, ahead of the project's, as it was tried (`cli/light-runner-setup-serializer`).
    const setupPerWorker = policy.module.engine === 'native'
    let workerSetUp = false
    let setupSerializers: readonly SnapshotPlugin[] = []
    const runSetupFiles = async (files: FileRegistry, paths: readonly string[]): Promise<void> => {
      if (!setupPerWorker) {
        for (const setup of paths) {
          if (scope === 'worker') files.invalidate(setup)
          await files.import(setup)
        }
        return
      }
      if (workerSetUp) return
      await coreRuntime.discardingRegistrations(async () => {
        for (const setup of paths) {
          const run: unknown = Reflect.get(Object(await files.import(setup)), 'default')
          if (typeof run === 'function') await run()
        }
      })
    }
    const importFile = async (path: string, evaluated?: () => void): Promise<unknown> => {
      const files = activeRegistry()
      const later = openSnapshotsLater
      if (later !== undefined) {
        openSnapshotsLater = undefined
        openSnapshots = await later()
      }
      // Under `none` one registry serves every file of the worker, so a module it already
      // evaluated is cached: the setup files and the test file itself (queued twice, or imported
      // by an earlier file) are dropped and evaluated again, while their dependencies stay shared.
      // Every other tier gives the file a new registry, where there is nothing to drop.
      const shared = scope === 'worker'
      await runSetupFiles(files, config.setupFiles)
      // A formatter a Jest transformer wrote (while it took a setup file, or an earlier file) goes:
      // jest-runner installs its own here, after `setupFiles`, for each file.
      resetTransformerStackFormatter(parts.stackFormatter)
      // The globals a dialect installs only after `setupFiles` (Jest's `describe`, `expect`, ...).
      activeScope().installLateGlobals()
      // `fakeTimers.enableGlobally` installs the clock here, as jestAdapter does after
      // `runTest` ran `setupFiles`: a setup file sees real timers, `setupFilesAfterEnv` fake ones.
      if (policy.timers.enableGlobally) activeScope().clock?.install()
      // The project's snapshot serializers, when the test framework starts: after `setupFiles` and
      // the globals, before `setupFilesAfterEnv`. Jest tries them ahead of its own and in the order
      // listed, so they are added in reverse (jestAdapterInit.ts L134-L136).
      const snapshotState = openSnapshots?.state
      if (snapshotState !== undefined) {
        for (const serializer of [...policy.snapshot.serializers].reverse()) {
          snapshotState.addSerializer(pluginOf(await files.import(serializer)))
        }
        if (workerSetUp) {
          for (const plugin of [...setupSerializers].reverse()) snapshotState.addSerializer(plugin)
        }
      }
      const before = snapshotState?.serializers.length ?? 0
      await runSetupFiles(files, config.setupFilesAfterEnv)
      if (setupPerWorker && !workerSetUp && snapshotState !== undefined) {
        // `addSerializer` puts a serializer first, so the ones the setup added lead the list.
        setupSerializers = snapshotState.serializers.slice(
          0,
          snapshotState.serializers.length - before,
        )
      }
      workerSetUp = setupPerWorker
      if (shared) {
        files.invalidate(path)
        // What the file starts with, its setup files run: an earlier file's leftovers are named now.
        // The check never throws; a throw here would fail the file, so it is guarded all the same.
        try {
          const warning = parts.sharedState?.begin(
            path,
            activeScope().environment?.global ?? globalThis,
          )
          if (warning !== undefined) context.sink.emit(warning)
        } catch {
          // Never the file's failure: the check is a warning.
        }
      }
      return await files.import(path, undefined, evaluated)
    }
    const lazyReport = lazyReportSink(
      observingSink(assertionCountSink(source, context.sink), (event) =>
        openSnapshots?.lifecycle.observe(event),
      ),
    )
    // What the coordinator provided to this project (Vitest's `provide`). A file of an isolated
    // worker reads its own copy, cloned on its first read and kept for the file, as Vitest's fresh
    // worker per file deserializes its own; under `none` the files share the worker's, as Vitest's
    // `isolate: false` worker does (`cli/vitest-provide-inject`, `-shared-worker`). Core's
    // `injectValue` (an `injected` fixture) and the host's (the dialect's `inject`) are this one.
    const workerProvided: Readonly<Record<string, unknown>> = project.provided
    const injectValue = (key: string): unknown => {
      if (parts.tier === 'none') return workerProvided[key]
      const scope = fileScope.getStore() ?? fallback
      if (scope === undefined) return workerProvided[key]
      scope.provided ??= structuredClone(workerProvided)
      return scope.provided[key]
    }
    const coreRuntime = await createRuntime({
      policy: policy.core,
      injectValue,
      behaviours,
      sink: lazyReport.sink,
      importFile,
      rootDir: config.rootDir,
      projectName: config.name,
      ci: config.ci,
      // `--expand` reaches the policy's `expect.expand`; a failed `node:assert` call's diff follows it.
      expand: policy.expect.expand,
    })
    parts.runtime = coreRuntime
    // Cleanup between tests (T4.10): where `registry.beforeEach` sits in a test's order is core's
    // call (before its first `beforeEach`, in its own async context). `activeMocks` is read when it
    // runs, because every file has its own registry. The project's own flags layer over the
    // policy's `mock.between` through the policy, so there is nothing else to pass.
    // Legacy timers enabled for every test are mock functions, so a `reset` leaves them with no
    // implementation: they are installed again after it, as jestAdapter's root `beforeEach` does
    // (jest-circus 30.5.2 `runner.js` L68-L74; a project's config, not the timers in use, decides).
    const reinstallLegacy =
      policy.mock.between.reset &&
      policy.timers.enableGlobally &&
      policy.timers.legacyAvailable &&
      config.fakeTimers?.legacyFakeTimers === true
    coreRuntime.onBeforeTryTask(() => {
      activeMocks().beforeEach({}, policy.mock.between)
      if (reinstallLegacy) activeScope().clock?.install()
    })
    // What `expect` owes a test when its attempt ends (T7.8): soft failures, `expect.assertions`,
    // `hasAssertions`, `requireAssertions` and async assertions nobody awaited, in the attempt's
    // own async context. Core adds one error per thrown value, so several are thrown together.
    const endOfTest = createEndOfTest({
      source,
      messages: table.messages,
      policy: policy.expect,
      hasAssertionsWhenFailed: policy.core.errors.hasAssertionsWhenFailed,
    })
    const checkEndOfTest: Parameters<typeof coreRuntime.onAttemptEnd>[0] = ({
      test,
      attempt,
      repeat,
      failed,
      fail,
    }) => {
      // One error each, as the runners report them (two soft failures are two errors).
      for (const error of endOfTest({ test, attempt, repeat, failed })) fail(error)
    }
    // `expect.lateAssertionCounts: 'running-test'`: the state source keeps which attempts are
    // running, from their start to their very end (after the test's callbacks). `expect.endOfTestChecks`:
    // the checks run after the last `afterEach` and the teardowns, or where the count closes, in the
    // same listener as the state source's `end`: each listener is awaited, so two would read the
    // count a turn apart.
    const lateCounts = policy.expect.lateAssertionCounts === 'running-test'
    const checksAtClose = policy.expect.endOfTestChecks === 'count-close'
    if (lateCounts) coreRuntime.onBeforeTryTask(source.begin)
    if (!checksAtClose) coreRuntime.onAfterTryTask(checkEndOfTest)
    if (lateCounts || checksAtClose) {
      coreRuntime.onAttemptEnd((info) => {
        if (checksAtClose) checkEndOfTest(info)
        if (lateCounts) for (const error of source.end(info)) info.fail(error)
      })
    }
    // Uncaught exceptions and rejections with no handler are charged by `errors.lateErrors` (T5.11),
    // on the process itself (`node:process`): inside an outer worker's file the global `process` is
    // that file's copy, which nothing emits on. Inside an outer worker, this one's listeners stand in
    // for the outer one's until `stop`.
    // Another project's files take this project's listeners off and theirs on (`activate`). Now that
    // this project's runtime exists, its listeners take over from the last project's in one step.
    parts.listen = () => coreRuntime.captureProcessErrors(process)
    listenAs(parts)
    // Lazy variables: `import { lazy } from 'provino'` reaches this runtime through its slot. It is
    // neutral, so every dialect gets it, and it goes in before the environment is prepared.
    const lazyRuntime = createLazyRuntime({
      host: coreRuntime.lazyHost,
      policy: policy.lazy,
      describe: coreRuntime.api.describe,
    })
    parts.uninstallLazy = installLazyRuntime(lazyRuntime)
    // A failed attempt hands its lazy values to the failure report (T6.10); a passing one does
    // nothing, so a test that passes pays for none of it.
    coreRuntime.onAfterTryTask(({ test, failed }) => {
      if (!failed) return
      const frame = coreRuntime.lazyHost.current()
      // Every failed attempt records, an empty list included, so an earlier attempt's values are
      // never shown for a later one that evaluated none.
      lazyReport.record(
        test.id,
        frame?.kind === 'test' ? lazyRuntime.evaluatedLazies(frame.run) : [],
      )
    })

    // The snapshot slice's behaviours, once: every file's state is built from them.
    const { snapshot } = policy
    const printerFactory =
      snapshot.printer === null ? null : await behaviours.load(snapshot.printer)
    parts.snapshots = {
      key: await behaviours.load(snapshot.key),
      keyToTestName: await behaviours.load(snapshot.keyToTestName),
      printer: printerFactory === null ? null : printerFactory(),
      resolvePath:
        snapshot.resolvePath === null ? null : await behaviours.load(snapshot.resolvePath),
      contextView:
        snapshot.contextView === null ? null : await behaviours.load(snapshot.contextView),
      // Made here, once, so the file's state holds no closure over a file's scope (its registry
      // would outlive the file: `--detectLeaks`).
      currentTestId: () => source.current().currentTestId,
      ...(config.snapshotResolver === undefined
        ? {}
        : {
            customResolver: {
              module: config.snapshotResolver,
              factory:
                snapshot.resolverFactory === null
                  ? null
                  : await behaviours.load(snapshot.resolverFactory),
            },
          }),
    }

    // A project module an environment loads (a custom Jest environment and what it requires) goes
    // through the project's transform with no mocks, as jest-runtime's `requireAndTranspileModule`
    // loads it: the coordinator-mode loader a global setup uses, made only when one is asked for.
    const environmentModules = projectModules(() =>
      // Jest loads an environment through its transformers before it installs its stack formatter
      // and sets the limit for the file, so what they write there never reaches a test.
      createCoordinatorLoader(config.rootDir, config.loader, policy.module, {
        realm: 'test',
        ...transformClientOption(transformClientFor(config)),
      }),
    )
    parts.environmentModules = environmentModules
    parts.environment = await adoptingGlobals(parts.globalBaseline, () =>
      prepareEnvironment(config.environment, environmentModules, realmOf(tier)),
    )
    if (config.environmentResolver !== undefined) {
      parts.pragmaEnvironments = {
        resolve: await behaviours.load(config.environmentResolver),
        base: config.environment,
        rootDir: config.rootDir,
        prepared: new Map(),
        requested: new Map(),
      }
    }

    // Jest's `roots` default to the root; a project's own `roots` arrive with B14c. A dialect that
    // lists the root mocks itself (`loader.manualMocks`, D266) replaces the roots' `__mocks__`.
    const roots = [config.rootDir]
    parts.modules = {
      policy,
      roots,
      extensions: config.loader.extensions,
      rootMocks: createRootMockIndex({
        roots,
        extensions: config.loader.extensions,
        mocks: config.loader.manualMocks,
      }),
    }

    const host: RuntimeGlobalsHost = {
      api: coreRuntime.api,
      expect,
      registry: activeRegistry,
      mocks: activeMocks,
      moduleMocks: activeModuleMocks,
      mockPolicy: policy.mock,
      timers: activeClock,
      timersPolicy: policy.timers,
      seed: config.seed,
      injectValue,
      environmentTornDown: () => (fileScope.getStore() ?? fallback)?.tornDown ?? true,
      setDefaultTimeout: (ms) => coreRuntime.setDefaultTimeout(ms),
      perCallTimeouts: policy.core.timeouts.perCall,
      testTimeoutMs: policy.core.timeouts.test,
      runStarted: () => coreRuntime.runStarted(),
      setDefaultRetry: (retry) => coreRuntime.setDefaultRetry(retry),
      setDescribeRetry: (retry) => coreRuntime.setDescribeRetry(retry),
      // Off the `realm` tier there is none, so a dialect's realm-aware check asks nothing.
      ...(fileGlobal === undefined ? {} : { fileRealm: fileGlobal }),
      onFileRealm: (listener) => {
        realmListeners.push(listener)
      },
    }
    // The dialect's legacy fake timers: the ref loads with the module that holds it (the Jest
    // dialect's runtime, already loaded for its globals); its implementation loads only when a
    // clock first installs it.
    if (policy.timers.legacy !== null) {
      const makeLegacy = await behaviours.load(policy.timers.legacy)
      parts.legacyTimers = (env) => makeLegacy(env, host) as () => FakeClock
    }
    // The scope also serves the imports (`@jest/globals`); the bindings a module's wrapper declares
    // are `config.loader.moduleScope`, which is empty when `injectGlobals` is off.
    if (config.moduleScope !== null) {
      const scopeFactory = await behaviours.load(config.moduleScope)
      // What the factory installs on the global as the worker boots is the worker's (D127).
      const values: unknown = await adoptingGlobals(parts.globalBaseline, () => scopeFactory(host))
      if (typeof values !== 'function') {
        throw new WorkerError(
          'ORCH_BAD_GLOBALS',
          `The module-scope factory ${config.moduleScope.module}#${config.moduleScope.export} did not return a function`,
        )
      }
      parts.moduleScope = values as ModuleScopeValues
      const dispose: unknown = Reflect.get(values, Symbol.dispose)
      if (typeof dispose === 'function') parts.disposeModuleScope = () => void dispose.call(values)
    }

    if (policy.core.injectGlobals && config.globals !== null) {
      const factory = await behaviours.load(config.globals)
      const built: unknown = await adoptingGlobals(parts.globalBaseline, () => factory(host))
      if (typeof built !== 'object' || built === null) {
        throw new WorkerError(
          'ORCH_BAD_GLOBALS',
          `The globals factory ${config.globals.module}#${config.globals.export} did not return an object`,
        )
      }
      parts.globals = splitGlobals(
        built as Readonly<Record<string, unknown>>,
        policy.core.globalsBeforeSetupFiles,
      )
    }
    // After the factory: it may extend `expect` (or add to it), and what it adds belongs to the
    // baseline that each file's restore returns to, not to something the first file leaked.
    parts.snapshot = snapshotRegistry(registry, expect)
  }

  /**
   * The timer wrappers that note a window file's work (#227, #230), put on the global by the
   * worker's first window file, after its environment's `setup` and before any of its modules load,
   * so a package that takes `setImmediate` as it loads (React's scheduler) takes the wrapper; a
   * worker that shares its process put them on at boot. They go into D127's baseline as the
   * worker's own globals (`adoptingGlobals`), so a shared external that reads `setTimeout` as it
   * loads is not taken for one that reads a per-file global.
   */
  async function installWindowWork(worker: Booted): Promise<FileWorkTracking> {
    const parts = started()
    parts.fileWork ??= await adoptingGlobals(worker.globalBaseline, () =>
      installFileWorkTracking(globalThis, () => fileScope.getStore()?.work),
    )
    return parts.fileWork
  }

  /**
   * The environment instance for a file: a new one for scope `file` (given the file's `signal`),
   * and for scope `worker` the worker's one while the files want the same kind of environment
   * (given the worker's lifetime signal, because it outlives the file it was made for; its
   * `testPath` stays that file's). A file whose docblock names another kind tears the current one
   * down first, so the global is restored before the next populates it: each environment is on the
   * global only while its own files run.
   */
  async function setUpEnvironment(
    worker: Booted,
    context: FileContext,
    pragmas: Pragmas,
  ): Promise<{
    readonly instance: EnvironmentInstance
    readonly name: string
    readonly prepared: PreparedEnvironment
  }> {
    const { scope } = worker
    // A pragma picks the environment for this file.
    const environment = await environmentFor(worker, pragmas, context.job.file)
    const current = worker.workerEnvironment
    if (current !== undefined) {
      if (current.prepared === environment) return current
      // Another kind: this one goes (the global is restored) before the next is set up. A global it
      // could not remove is the worker's to report, as at `stop`.
      worker.workerEnvironment = undefined
      const leaked = leakedGlobalsOf(await current.instance.teardown(), current.name)
      if (leaked.length > 0) context.sink.emit(workerLeakEvent(leaked))
    }
    const instance = await setupEnvironment(environment, {
      scope,
      testPath: context.job.file,
      pragmas,
      console: context.console,
      signal: scope === 'worker' ? workerLifetime.signal : context.signal,
      // A copy of `process` for the file, or the worker's own (`orchestrator.processObject`).
      processObject: worker.modules.policy.orchestrator.processObject,
      // Whose built-ins a window's DOM classes end in (`orchestrator.windowIntrinsics`).
      windowIntrinsics: worker.modules.policy.orchestrator.windowIntrinsics,
    })
    const set = { instance, name: environment.environment.name, prepared: environment }
    if (scope === 'worker') worker.workerEnvironment = set
    return set
  }

  /**
   * The prepared environment for a file: the project's own, or the one its docblock names, resolved
   * by the dialect and prepared once per kind (the same ref and options is the same kind).
   */
  async function environmentFor(
    worker: Booted,
    pragmas: Pragmas,
    file: string,
  ): Promise<PreparedEnvironment> {
    const names = worker.modules.policy.orchestrator.environmentPragmas
    const name = names
      .map((pragma) => pragmaValue(pragmas, pragma))
      .find((value) => value !== undefined)
    if (name === undefined || name === '') return worker.environment
    const optionsText = names
      .map((pragma) => pragmaValue(pragmas, `${pragma}-options`))
      .find((value) => value !== undefined)
    const known = worker.pragmaEnvironments
    if (known === undefined) {
      throw new WorkerError(
        'ORCH_BAD_ENVIRONMENT',
        `${file} asks for the environment "${name}" in its docblock, but this project's dialect can't resolve one`,
      )
    }
    const requestKey = `${name}\0${optionsText ?? ''}`
    const requested = known.requested.get(requestKey)
    if (requested !== undefined) return requested
    let options: JsonValue = null
    if (optionsText !== undefined) {
      try {
        options = JSON.parse(optionsText) as JsonValue
      } catch (cause) {
        throw new WorkerError(
          'ORCH_BAD_ENVIRONMENT',
          `${file}: the @${names[0]}-options docblock must be JSON (${optionsText})`,
          { cause },
        )
      }
    }
    const ref = await known.resolve({
      name,
      options,
      rootDir: known.rootDir,
      testPath: file,
      base: known.base,
    })
    const key = JSON.stringify([ref.module, ref.export, ref.options])
    let prepared = known.prepared.get(key)
    if (prepared === undefined) {
      try {
        prepared = await adoptingGlobals(worker.globalBaseline, () =>
          prepareEnvironment(ref, worker.environmentModules, realmOf(worker.tier)),
        )
      } catch (error) {
        // Name the file, and for a realm mismatch what it asked for and the tier it runs at.
        if (error instanceof WorkerError && error.code === 'ORCH_BAD_ENVIRONMENT') {
          throw docblockEnvironmentError(file, name, worker.tier, error)
        }
        throw error
      }
      known.prepared.set(key, prepared)
    }
    known.requested.set(requestKey, prepared)
    return prepared
  }

  /** The filters this file's job carries; `exactOptionalPropertyTypes` forbids passing `undefined`. */
  function filtersOf(job: FileJob, shuffleSeed: number | undefined) {
    return {
      ...(job.testNamePattern === undefined ? {} : { testNamePattern: job.testNamePattern }),
      ...(job.testIds === undefined ? {} : { testIds: job.testIds }),
      ...(job.lines === undefined ? {} : { lines: job.lines }),
      // Whatever the job carries is forwarded: core fails the file for a value that is not `true`.
      ...(job.collectOnly === undefined ? {} : { collectOnly: job.collectOnly }),
      // A randomized run shuffles every file with the run's seed.
      ...(shuffleSeed === undefined ? {} : { shuffleSeed }),
    }
  }

  /**
   * Puts `listen`'s process error listeners on (a project's `captureProcessErrors`) and returns
   * what takes them off. Inside an outer worker's process they stand in for the outer worker's,
   * which go back when they come off.
   */
  function listenFor(listen: () => () => void): () => void {
    return processParts?.restoreOuterSlots === undefined
      ? listen()
      : listenInPlaceOfOuter(process, listen)
  }

  /**
   * Puts `parts`' process error listeners on in place of the ones on now, in one synchronous step,
   * so some runtime always hears an uncaught error. Nothing to do for a project with no runtime yet,
   * or the one already listening.
   */
  function listenAs(parts: Partial<Booted>): void {
    const listen = parts.listen
    if (listen === undefined || listening?.owner === parts) return
    listening?.off()
    listening = { owner: parts, off: listenFor(listen) }
  }

  /** Takes every project's process error listeners off. */
  function stopListening(): void {
    listening?.off()
    listening = undefined
  }

  /**
   * Takes the active project's slots off and puts the stack formatter the worker found back, in
   * one synchronous step. The error listeners stay, for whatever comes next to take over.
   */
  function takeOffSlots(worker: ProcessParts): void {
    const from = active
    if (from === undefined) return
    active = undefined
    removeSlots(from.slots ?? [])
    restoreDescriptor(Error, 'prepareStackTrace', worker.baseFormatter)
  }

  /**
   * Makes `parts` the project whose pieces are on the process, in one synchronous step: its slots
   * (`PROCESS_SLOTS`), its stack formatter and, with `withListeners`, its process error listeners,
   * in place of the project's before. Nothing to do for the project already on, so a worker of one
   * project never switches.
   */
  function activate(worker: ProcessParts, parts: Partial<Booted>, withListeners = true): void {
    if (active !== parts) {
      takeOffSlots(worker)
      putSlots(parts.slots ?? [])
      restoreDescriptor(
        Error,
        'prepareStackTrace',
        parts.formatterDescriptor ?? worker.baseFormatter,
      )
      active = parts
    }
    if (withListeners) listenAs(parts)
  }

  /**
   * Boots `project` (from `config`, its config already read, else read now) with no other project's
   * slots or stack formatter on the process. The last project's error listeners stay on until this
   * one's runtime takes over (`boot`), so a late error of that project's files is heard while this
   * one boots. A boot that throws is kept as the project's failure: each of its files fails with
   * it, with the last project that booted listening, and the other projects run on.
   */
  async function bootProject(
    context: WorkerContext,
    worker: ProcessParts,
    project: WorkerProject,
    config?: SerializedProjectConfig,
  ): Promise<ProjectEntry> {
    const entry: ProjectEntry = { parts: {}, failure: undefined }
    projects.set(project.identity, entry)
    const before = listening?.owner
    takeOffSlots(worker)
    active = entry.parts
    try {
      await boot(
        context,
        worker,
        project,
        config ?? parseProjectConfig(project.config),
        entry.parts,
      )
    } catch (error) {
      entry.failure = { error }
      if (before !== undefined) listenAs(before)
    } finally {
      entry.parts.ownSlots = ownSlotValues(worker.slotsFound)
      entry.parts.slots = slotDescriptorsOf(entry.parts.ownSlots)
    }
    return entry
  }

  /**
   * The booted project a file runs in: the one it names (`FileJob.project`), else the worker's
   * first, booted now from what the coordinator sent for it (`FileContext.bootProject`) when this
   * is its first file here.
   */
  async function projectFor(context: FileContext, worker: ProcessParts): Promise<Booted> {
    const identity = context.job.project ?? worker.initIdentity
    let entry = projects.get(identity)
    if (entry === undefined) {
      // Below `realm` a worker's files share what a project's runtime holds: one project only.
      if (worker.tier !== 'realm') {
        throw new WorkerError(
          'ORCH_BAD_JOB',
          `${context.job.file} is a file of the project "${identity}", and this worker, at the "${worker.tier}" tier, serves only "${worker.initIdentity}"`,
        )
      }
      const project = context.bootProject
      if (project?.identity !== identity) {
        throw new WorkerError(
          'ORCH_BAD_JOB',
          `${context.job.file} is a file of the project "${identity}", which this worker was never sent`,
        )
      }
      entry = await bootProject(context, worker, project)
    }
    if (entry.failure !== undefined) throw entry.failure.error
    const { parts } = entry
    if (!isBooted(parts)) {
      throw new WorkerError('ORCH_NOT_STARTED', 'The worker runtime has not started')
    }
    activate(worker, parts)
    return parts
  }

  return {
    async start(context): Promise<void> {
      const { worker, config } = bootWorker(context)
      processParts = worker
      const first: WorkerProject = {
        identity: worker.initIdentity,
        config: context.init.config,
        provided: context.init.provided,
      }
      const entry = await bootProject(context, worker, first, config)
      // Below `realm` a failed boot fails `start`: the worker serves that one project only.
      if (entry.failure !== undefined && worker.tier !== 'realm') throw entry.failure.error
    },

    async runFile(context): Promise<FileOutcome> {
      const started = processParts
      if (started === undefined) {
        throw new WorkerError('ORCH_NOT_STARTED', 'The worker runtime has not started')
      }
      const { job } = context
      if (!(await writableUnlessAborted(context.sink, context.signal))) return {}
      // Watch mode: modules that changed since this worker's last file are read and compiled again,
      // by every project the worker booted (each has a loader of its own).
      if (job.staleModules !== undefined && job.staleModules.length > 0) {
        for (const { parts } of projects.values()) parts.loader?.dropRecords(job.staleModules)
      }
      const worker = await projectFor(context, started)

      // The worker owns the mock registry, not core: a new one per file, or (isolation `none`, where
      // everything is kept) the worker's own, made for the first file and disposed in `stop`.
      const mocks = worker.workerMocks ?? createMockRegistry()
      // Under `per-file` the loader serves the copy the environment installs as the builtin `process`;
      // under `shared` it hands none, so a stub of the global never reaches `import 'node:process'`.
      const fileProcess: FileProcess | undefined =
        worker.modules.policy.orchestrator.processObject === 'per-file'
          ? { value: undefined }
          : undefined
      // The `realm` tier: the file's vm context, which its environment makes after the registry.
      const realmContext = newRealmContext(worker.tier)
      const { registry, moduleMocks, pragmas } = openRegistries(
        worker,
        job,
        mocks,
        fileProcess,
        realmContext,
      )
      if (worker.scope === 'worker') worker.workerMocks = mocks
      let instance: EnvironmentInstance | undefined
      const { globals } = worker
      const thisFile: FileScope = {
        registry,
        mocks,
        moduleMocks,
        installLateGlobals: () => {
          if (globals !== undefined && instance !== undefined) {
            installGlobals(instance.global, globals.after)
          }
        },
        clock: undefined,
        tornDown: false,
        environment: undefined,
        realmGlobal: undefined,
        work: undefined,
        provided: undefined,
      }
      fallback = thisFile
      let environmentName = worker.environment.environment.name
      const errors: unknown[] = []
      let snapshotReport: SnapshotFileReport | null = null
      try {
        // A shared external that raised the limit as it loaded (a compiler that sets it to
        // Infinity) must not carry it into this file: each file starts at the policy's value, before
        // the environment's setup and the setup files (`OrchestratorPolicy.stackTraceLimit`).
        const traceLimit = worker.modules.policy.orchestrator.stackTraceLimit
        if (traceLimit !== null) Error.stackTraceLimit = traceLimit
        const set = await setUpEnvironment(worker, context, pragmas)
        instance = set.instance
        if (realmContext !== undefined) {
          worker.copySlots ??= slotsCopier()
          const global = enterFileRealm(realmContext, instance, traceLimit, worker.copySlots)
          thisFile.realmGlobal = new WeakRef(global)
        }
        if (fileProcess !== undefined) fileProcess.value = installedProcess(instance.global)
        thisFile.environment = instance
        environmentName = set.name
        // What the dialect's runner does to a context it made, before any of the file's code runs.
        if (realmContext?.global !== undefined) {
          tellFileRealm(worker.fileRealmListeners, realmContext.global, {
            name: set.name,
            options: set.prepared.options,
          })
        }
        // A window (the wrappers are on the global once the worker's first window file, or its
        // boot in a shared process, installed them): what the file queues on the timers from now
        // on is noted, to be drained and cleared before it closes.
        if (worker.tracksWindowWork && 'document' in instance.global) {
          thisFile.work = (await installWindowWork(worker)).track()
        }
        // The fake clock of this file, on the environment's global (the registry tier keeps one
        // global per file): each callback it schedules runs as the test that scheduled it.
        const { legacyTimers } = worker
        const env = instance.global
        thisFile.clock = createFakeClock(env, worker.modules.policy.timers, {
          bind: currentTest.bind,
          // jest-runtime layers every install over the project's `fakeTimers`, `enableGlobally`'s too.
          defaults: worker.fakeTimers as FakeTimersConfig | undefined,
          legacy: legacyTimers && legacyTimers(env),
        })
        // The rest go on after `setupFiles` (`importFile`). Under `none` the environment, and so
        // the late globals of the file before, persist: a later file's `setupFiles` sees them.
        // Deliberate: Jest has no `none` to match, and the tier keeps everything (runtime.test.ts
        // pins it).
        // Jest's `globals` config: copied for each file and defined before anything else (the
        // environment constructor's `installCommonGlobals`), so `setupFiles` see them.
        if (worker.globalValues !== undefined) {
          installGlobals(instance.global, structuredClone(worker.globalValues))
        }
        // Only on the project's own environment: one a docblock picks runs through the dialect's
        // adapter, whose class sets its own (Jest's jsdom environment sets none).
        if (worker.globalSymbolValues !== undefined && set.prepared === worker.environment) {
          installSymbolGlobals(instance.global, structuredClone(worker.globalSymbolValues))
        }
        if (globals !== undefined) installGlobals(instance.global, globals.before)
        worker.source.startFile(job.file)
        // The file's snapshots: the state, or the dialect's view of it (`snapshot.contextView`),
        // is where the matchers find it (Jest's `setState({ snapshotState, testPath })`), and the
        // lifecycle follows the file's events.
        const { key, keyToTestName, printer, contextView, currentTestId } = worker.snapshots
        const open = async (): Promise<OpenSnapshots> => {
          const snapshots = openFileSnapshots({
            testPath: job.file,
            update: job.updateSnapshots,
            expand: worker.modules.policy.expect.expand,
            policy: worker.modules.policy.snapshot,
            key,
            keyToTestName,
            printer,
            resolvePath: await snapshotPaths(
              worker.snapshots,
              registry,
              worker.modules.policy.snapshot.extension,
            ),
            contextView,
            // The attempt a view's snapshot belongs to, so a retry takes it back too.
            currentTestId,
            // What an inline edit's positions are in, so the coordinator writes it only there.
            loadedSource: loadedSourceOf(worker.loader),
          })
          Object.assign(worker.source.file(), { snapshotState: snapshots.matcherSnapshotState })
          return snapshots
        }
        if (worker.snapshots.customResolver === undefined) openSnapshots = await open()
        else openSnapshotsLater = open
        // The coordinator's id for the file (D23), so every event carries the id it expects.
        // An environment that listens (Jest's `handleTestEvent`) gets the file's lifecycle events.
        const environment = set.instance
        const listens = environment.onTestEvent !== undefined
        // A `cancel` (a test-level bail, the coordinator going away) aborts the file's signal, and
        // core cancels the file from wherever it is (T5.12): its running test is given up and the
        // tests left are skipped as cancelled.
        await fileScope.run(thisFile, () =>
          worker.runtime.runFile(job.file, {
            fileId: job.fileId,
            signal: context.signal,
            ...filtersOf(job, worker.shuffleSeed),
            ...(listens ? { lifecycle: (event) => environment.onTestEvent?.(event) } : {}),
            ...(environment.registrationTarget === undefined
              ? {}
              : { registrationTarget: () => environment.registrationTarget?.() }),
          }),
        )
        // A collect-only file ran no test: `finish` would save the file and report every stored
        // snapshot as unchecked. A file whose snapshots never opened reports none.
        if (job.collectOnly !== true) snapshotReport = openSnapshots?.lifecycle.finish() ?? null
      } catch (error) {
        errors.push(error)
      } finally {
        openSnapshots = undefined
        openSnapshotsLater = undefined
      }

      // `--logHeapUsage` measures after the file ran and before its environment goes (`runTest.ts`).
      const heap = job.logHeapUsage === true ? heapUsedBytes() : undefined
      // Teardown, always, in this order. A step that throws doesn't stop the next ones. The mock
      // registry goes first, while the environment is alive: a spy on a global (`Math.random`) is
      // put back before the environment's own check of the global, and before the next file. With
      // `none` the environment, the custom matchers, the globals and the mocks persist for the
      // next file, as with Vitest's `isolate: false`: only the file registry goes.
      // What the file loaded, read before the registry's disposal empties it (U5: the `deps` event).
      const deps = registry.loadedModules()
      // Istanbul's counters are taken now, while the file's modules and environment are alive and
      // before the next file starts counting (V8's are taken once, when the worker stops).
      const coverage = worker.coverage
      if (coverage !== undefined && coverage.provider === 'istanbul') {
        errors.push(
          ...(await runAll([
            () =>
              sendCoverage(
                coverage.collector,
                context.sink,
                job.fileId,
                job.file,
                // A `realm` file's modules keep their counters on its own global.
                worker.tier === 'realm' ? instance?.global : undefined,
              ),
          ])),
        )
      }
      let leaked: readonly string[] = []
      const teardownEnvironment = async (): Promise<void> => {
        // The environment reports a global it couldn't remove instead of throwing (D22).
        if (instance === undefined) return
        const report = await instance.teardown()
        leaked = leakedGlobalsOf(report, environmentName)
      }
      const restoreMatchers = () => worker.snapshot.restore()
      // Under `none`, after the rest of the teardown: what the file changed in the shared state
      // and the modules it reached (`deps`). It never throws; a throw would fail the file.
      const endSharedState = (reached: readonly ModuleId[]): void => {
        try {
          worker.sharedState?.end(reached)
        } catch {
          // Never the file's failure: the check is a warning.
        }
      }
      const disposeRegistry = () => registry.dispose()
      const disposeMocks = () => mocks.dispose()
      // The module-mock registry before the mock registry: its mocks are in `mocks`. One per file
      // in every tier, so it goes under `none` too (B13c Gap 9).
      const disposeModuleMocks = () => thisFile.moduleMocks.dispose()
      // The real timers go back first: a callback the mock teardown or the environment fires must
      // not meet a fake clock of a file that is over.
      const disposeClock = () => thisFile.clock?.dispose()
      // With the real timers back and the window still up: the file's queued one-shot work runs
      // (a shared scheduler's flush clears its own flag), then what is left is cleared (#227).
      const settleWork = async (): Promise<void> => {
        if (thisFile.work !== undefined) await settleFileWork(thisFile.work)
      }
      // `orchestrator.nodeImmediatesAtTeardown: 'drain'`: the Node immediates the file left pending
      // (`node:timers`' own, which no wrapper sees) run while its globals are still there.
      const drainImmediates = async (): Promise<void> => {
        // Not at the `realm` tier: there the runtime's teardown and the environment's come first
        // and only then does the worker wait one real `setImmediate` (`nextMacrotask` after
        // `runFile`), so a late immediate runs after the environment's teardown, as in Jest.
        if (
          worker.tier !== 'realm' &&
          worker.modules.policy.orchestrator.nodeImmediatesAtTeardown === 'drain'
        ) {
          await drainNodeImmediates()
        }
      }
      // The first window file's environment read the global before the wrappers went on, so its
      // restore put Node's own timers back: the wrappers return for the files after it.
      const reinstateWrappers = () => started.fileWork?.reinstate()
      errors.push(
        ...(await runAll(
          worker.scope === 'file'
            ? [
                disposeClock,
                drainImmediates,
                settleWork,
                disposeModuleMocks,
                disposeMocks,
                teardownEnvironment,
                reinstateWrappers,
                restoreMatchers,
                disposeRegistry,
              ]
            : [disposeClock, disposeModuleMocks, disposeRegistry, () => endSharedState(deps)],
        )),
      )
      thisFile.tornDown = true
      // Async frames the file left behind keep this scope alive: not its environment too.
      thisFile.environment = undefined
      fallback = undefined
      // `--detectLeaks`: nothing the file's async frames hold may reach what is checked below. A
      // callback the file left behind finds disposed registries, as it does without the flag.
      if (job.detectLeaks === true) Object.assign(thisFile, disposedScope(worker, job))
      // A warning, before the file finishes: through the same sink as the file's own events, so it
      // arrives after them and before `fileDone`. It has no task: the file's tasks have ended.
      if (leaked.length > 0) context.sink.emit(fileLeakEvent(job.file, leaked))
      rethrow(errors, `Tearing down ${job.file} failed`)
      // `--detectLeaks`: the file's registry and environment, held weakly. The check runs after this
      // function has returned (`startWorker`), when nothing here still names them.
      const isLeaking =
        job.detectLeaks === true
          ? createLeakCheck([
              registry,
              ...(registry.leakTargets?.() ?? []),
              // The environment instance, as jest-runner 30.5.2 hands its `LeakDetector` the
              // environment (`testWorker.js` L186). Not a `realm` file's vm context: every
              // function the file made belongs to it, so the runtime's hold on the file just run
              // (its test functions until the next file) would read as a leak; the next file lets go.
              ...(instance === undefined ? [] : [instance]),
            ])
          : undefined
      // What the loader learned while this file ran (D127), for the coordinator's results cache.
      const reevaluated = worker.loader.takeLearnedExternals()
      return {
        deps,
        ...(reevaluated.length === 0 ? {} : { reevaluated }),
        ...(heap === undefined ? {} : { heapUsedBytes: heap }),
        ...(isLeaking === undefined ? {} : { isLeaking }),
        ...(leaked.length > 0 ? { leakedGlobals: leaked } : {}),
        ...(snapshotReport === null || isEmptyReport(snapshotReport)
          ? {}
          : { snapshot: snapshotReport }),
      }
    },

    abandon(): void {
      for (const { parts } of projects.values()) {
        markSlotsStopped(parts.ownSlots ?? ownSlotValues(processParts?.slotsFound))
      }
    },

    async stop(context): Promise<void> {
      const torn = [...projects.values()].reverse()
      // Kept for the teardown below: what the worker found (its stack formatter, its slots) is what
      // each project's own pieces come off to.
      const worker = processParts
      projects = new Map()
      processParts = undefined
      // Before anything is taken out: a worker booting in this process from now on adopts none of it.
      for (const { parts } of torn) {
        markSlotsStopped(parts.ownSlots ?? ownSlotValues(worker?.slotsFound))
      }
      // Under `none` the worker's registry is disposed below; nothing may reach it afterwards.
      fallback = undefined
      let leaked: readonly string[] = []
      const errors: unknown[] = []
      // Each project in the reverse of the order it booted, with its own pieces on the process, so
      // each undo finds what it put on and puts back what it found.
      for (const { parts } of torn) {
        if (worker !== undefined) activate(worker, parts, false)
        errors.push(...(await stopProject(parts, context)))
        // What its undo left (a formatter code wrote since) stays: no one's pieces are on now.
        active = undefined
      }
      errors.push(
        ...(await runAll([
          // The timer wrappers come off the global (a package that took one keeps a pass-through).
          () => worker?.fileWork?.uninstall(),
          // The worker environment's teardown ran with its signal still live.
          () => workerLifetime.abort(),
          () => worker?.restoreWorkerNumber?.(),
          () => worker?.unhookSubpaths?.(),
          // Last, once this worker's own are out: what an outer worker in this process held.
          () => worker?.restoreOuterSlots?.(),
        ])),
      )
      // The worker-scoped environment (isolation `none`) reports once, here, before `stopped`.
      if (leaked.length > 0) context.sink.emit(workerLeakEvent(leaked))
      rethrow(errors, 'Stopping the worker runtime failed')

      /** One project's own teardown; what it throws is returned. */
      async function stopProject(
        torn: Partial<Booted>,
        context: WorkerContext,
      ): Promise<unknown[]> {
        return await runAll([
          stopListening,
          // While the worker environment is alive (isolation `none`).
          () => torn.workerMocks?.dispose(),
          () => torn.sharedState?.stop(),
          () => torn.runtime?.dispose(),
          async () => {
            if (torn.workerEnvironment === undefined) return
            const { instance, name } = torn.workerEnvironment
            leaked = leakedGlobalsOf(await instance.teardown(), name)
          },
          // V8's one take, while the loader still knows its modules.
          async () => {
            const coverage = torn.coverage
            if (coverage === undefined) return
            try {
              if (coverage.provider === 'v8')
                await sendCoverage(coverage.collector, context.sink, null)
            } finally {
              await coverage.collector.stop()
            }
          },
          () => torn.loader?.[Symbol.dispose](),
          // After the worker environment's teardown, which may still run the class it loaded.
          () => torn.environmentModules?.dispose(),
          () => torn.unmapStacks?.(),
          () => torn.restoreTraceLimit?.(),
          () => torn.uninstallLazy?.(),
          () => torn.disposeModuleScope?.(),
          () => torn.slot?.uninstall(),
        ])
      }
    },
  }
}
