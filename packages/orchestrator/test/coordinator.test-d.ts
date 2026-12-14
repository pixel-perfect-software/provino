// The coordinator entry's public API: file ids, the run, discovery, the results cache, the
// sequencer, the pool, the worker key and the exit codes.
import type { ResolvedProject } from '@provino/config'
import {
  collectOpenHandles,
  createFileDispatch,
  createHistorySequencer,
  createPool,
  createResultsCache,
  type DiscoveredFile,
  defaultCacheDir,
  defaultMaxWorkers,
  defaultWorkerMemoryLimit,
  discoverByRules,
  discoverFiles,
  discoverProject,
  ExitCode,
  type ExitCodeOptions,
  exitCodeFor,
  type FileDispatch,
  type FileDone,
  type FileRequest,
  fileIdOf,
  type InBandInput,
  isProvinoCacheDir,
  isRunSignal,
  type OpenHandleOptions,
  type OpenHandleTracker,
  OrchestratorError,
  type OrchestratorErrorCode,
  type Pool,
  type PoolDeps,
  type PoolErrorKind,
  type PoolOutcome,
  type ResultsCache,
  RUN_SIGNALS,
  type RunProjectOptions,
  type RunSignal,
  relativePosix,
  resolveLocations,
  runProject,
  runProjects,
  type StartCost,
  type StartCostSample,
  sameWorkerKey,
  selectFiles,
  shouldRunInBand,
  type TransportForOptions,
  testFilePredicate,
  transportFor,
  type WorkerKeyInput,
  workerKeyOf,
} from '@provino/orchestrator'
import type {
  CloneSafe,
  FileFilter,
  FileHistory,
  FileJob,
  IsolationTier,
  OpenHandle,
  PoolKind,
  PoolOptions,
  ReporterBus,
  RunSummary,
  ScheduleInput,
  Sequencer,
  TaskId,
  TransportFactory,
  WorkerExit,
  WorkerInit,
  WorkerKey,
  WorkerProject,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

declare const bus: ReporterBus
declare const project: ResolvedProject
declare const summary: RunSummary
declare const poolOptions: PoolOptions
declare const poolDeps: PoolDeps

// A file's id is a `TaskId` made from the project name and the file's relative path (D23).
expectTypeOf(fileIdOf).parameters.toEqualTypeOf<[project: string, relativePath: string]>()
expectTypeOf(fileIdOf).returns.toEqualTypeOf<TaskId>()

// @ts-expect-error the relative path is required: the id is made of both
fileIdOf('web')
// @ts-expect-error the project name is a string
fileIdOf(undefined, 'a.test.ts')

// A file's path relative to the root, with POSIX separators.
expectTypeOf(relativePosix).parameters.toEqualTypeOf<[rootDir: string, file: string]>()
expectTypeOf(relativePosix).returns.toEqualTypeOf<string>()
// @ts-expect-error both the root and the file are required
relativePosix('/p')
// @ts-expect-error a path, not a URL
relativePosix('/p', new URL('file:///p/a.test.ts'))

// ---- runProject: a resolved project and a bus in, a summary out.
expectTypeOf(runProject).parameters.toEqualTypeOf<[ResolvedProject, RunProjectOptions]>()
expectTypeOf(runProject).returns.toEqualTypeOf<Promise<RunSummary>>()
expectTypeOf<RunProjectOptions['bus']>().toEqualTypeOf<ReporterBus>()
expectTypeOf<RunProjectOptions['cache']>().toEqualTypeOf<ResultsCache | false | undefined>()
expectTypeOf<RunProjectOptions['signal']>().toEqualTypeOf<AbortSignal | undefined>()
// `detectLeaks` is a project's key: which projects check, not a run-wide switch (B23d A4).
expectTypeOf<RunProjectOptions['detectLeaks']>().toEqualTypeOf<
  ((project: ResolvedProject) => boolean) | undefined
>()
expectTypeOf<RunProjectOptions['logHeapUsage']>().toEqualTypeOf<boolean | undefined>()
// @ts-expect-error a run-wide flag is not a per-project question
const runWide: RunProjectOptions['detectLeaks'] = true
void runWide
void runProject(project, { bus })
void runProject(project, { bus, cache: false, testNamePattern: 'works', pool: { maxWorkers: 2 } })
// @ts-expect-error the bus is required: every event goes through it
void runProject(project, {})
// @ts-expect-error a project is a `ResolvedProject`, not a path to a config file
void runProject('provino.config.ts', { bus })
// @ts-expect-error the cache is a `ResultsCache` or `false`; `true` has no directory to use
void runProject(project, { bus, cache: true })
// @ts-expect-error the pool kind is one of forks, threads and inline
void runProject(project, { bus, pool: { kind: 'processes' } })
// @ts-expect-error the test name pattern is a string (it is compiled here, once)
void runProject(project, { bus, testNamePattern: /works/ })
// @ts-expect-error recycle policies take numbers
void runProject(project, { bus, pool: { recycle: { maxFilesPerWorker: '10' } } })
// @ts-expect-error the file deadline is a number of milliseconds
void runProject(project, { bus, pool: { fileTimeoutMs: '5s' } })
// @ts-expect-error the heap limit is a number of MB
void runProject(project, { bus, pool: { heapLimitMb: '256' } })
// @ts-expect-error bail takes a count, in an object (`RunRequest.bail`'s shape)
void runProject(project, { bus, bail: 2 })
// @ts-expect-error the signals are AbortSignals
void runProject(project, { bus, forceSignal: true })
void runProject(project, {
  bus,
  bail: { count: 2 },
  detectOpenHandles: true,
  signal: new AbortController().signal,
  forceSignal: new AbortController().signal,
  pool: {
    fileTimeoutMs: 5000,
    heapLimitMb: 256,
    recycle: { memoryLimitBytes: 0, maxFilesPerWorker: 3 },
  },
})

// ---- Errors carry a code from a closed set.
expectTypeOf<OrchestratorError['code']>().toEqualTypeOf<OrchestratorErrorCode>()
expectTypeOf<'ORCH_BAD_PATTERN'>().toExtend<OrchestratorErrorCode>()
expectTypeOf<'ORCH_NOT_IMPLEMENTED'>().toExtend<OrchestratorErrorCode>()
expectTypeOf<'ORCH_BAD_EVENT'>().toExtend<OrchestratorErrorCode>()
// @ts-expect-error a code outside the set
new OrchestratorError('ORCH_BAD_CONFIG', 'that code belongs to the worker')

// ---- Exit codes: Track 9's constants, and a function of the summary and the policy.
expectTypeOf(ExitCode).toEqualTypeOf<{
  readonly Pass: 0
  readonly TestFailure: 1
  readonly UsageError: 2
  readonly Sighup: 129
  readonly Sigint: 130
  readonly Sigterm: 143
}>()
// @ts-expect-error the codes are constants
ExitCode.Pass = 3
// The signals that end a run: one table, each with the reason of the summary and the exit code.
expectTypeOf<RunSignal>().toEqualTypeOf<'SIGINT' | 'SIGTERM' | 'SIGHUP'>()
expectTypeOf(RUN_SIGNALS.SIGHUP).toEqualTypeOf<{
  readonly reason: 'hangup'
  readonly exitCode: 129
}>()
expectTypeOf(isRunSignal).guards.toEqualTypeOf<RunSignal>()
// @ts-expect-error a signal that does not end a run has no entry
RUN_SIGNALS.SIGUSR1
expectTypeOf(exitCodeFor).parameters.toEqualTypeOf<[RunSummary, ExitCodeOptions]>()
expectTypeOf(exitCodeFor).returns.toEqualTypeOf<number>()
exitCodeFor(summary, { policy: project.policy })
exitCodeFor(summary, { policy: project.policy, passWithNoTests: true, reporterFailures: [] })
// @ts-expect-error the policy gives the exit codes, so it is required
exitCodeFor(summary, {})
// @ts-expect-error the summary comes first
exitCodeFor({ policy: project.policy })
// @ts-expect-error passWithNoTests is a boolean
exitCodeFor(summary, { policy: project.policy, passWithNoTests: 'yes' })

// ---- Discovery.
expectTypeOf(discoverFiles).returns.toEqualTypeOf<Promise<readonly DiscoveredFile[]>>()
expectTypeOf<DiscoveredFile>().toEqualTypeOf<{
  readonly path: string
  readonly relativePath: string
  readonly sizeBytes: number
}>()
void discoverFiles({ rootDir: '/p', include: ['**/*.test.ts'], exclude: [] })
// @ts-expect-error all three are required: the globs have no defaults here, the policy has them
void discoverFiles({ rootDir: '/p' })
// @ts-expect-error a glob list, not one glob
void discoverFiles({ rootDir: '/p', include: '**/*.test.ts', exclude: [] })

// By a dialect reader's rules (B14c): the rules, what a glob sees, and a project's whole file set.
expectTypeOf(discoverByRules).returns.toEqualTypeOf<Promise<readonly DiscoveredFile[]>>()
expectTypeOf(discoverProject).parameters.toEqualTypeOf<[ResolvedProject]>()
expectTypeOf(discoverProject).returns.toEqualTypeOf<Promise<readonly DiscoveredFile[]>>()
expectTypeOf(testFilePredicate).returns.toEqualTypeOf<(absolutePath: string) => boolean>()
// @ts-expect-error the rules are required: without them there is nothing to apply
void discoverByRules({ rootDir: '/p', globMatchesOn: 'absolute-path' })
void discoverByRules({
  rootDir: '/p',
  // @ts-expect-error a glob sees the absolute path or the path from the root, nothing else
  globMatchesOn: 'basename',
  discovery: {
    roots: ['/p'],
    extensions: ['ts'],
    includePatterns: { kind: 'glob', patterns: [] },
    excludePatterns: [],
    crawlIgnorePatterns: [],
  },
})

// File filters from a command line narrow a run and a listing the same way.
expectTypeOf(selectFiles).returns.toEqualTypeOf<readonly DiscoveredFile[]>()
expectTypeOf<RunProjectOptions['fileFilters']>().toEqualTypeOf<readonly FileFilter[] | undefined>()
expectTypeOf<RunProjectOptions['cwd']>().toEqualTypeOf<string | undefined>()
expectTypeOf<RunProjectOptions['runInBand']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<NonNullable<RunProjectOptions['fileFilter']>>().parameters.toEqualTypeOf<
  [ResolvedProject, readonly DiscoveredFile[]]
>()
expectTypeOf<NonNullable<RunProjectOptions['fileFilter']>>().returns.toEqualTypeOf<
  Promise<readonly DiscoveredFile[]> | readonly DiscoveredFile[]
>()
// @ts-expect-error a filter takes the project and its files, not paths
const badFilter: RunProjectOptions['fileFilter'] = (paths: readonly string[]) => paths
void badFilter
// A queue order a dialect supplies is the sequencer's `sort`: schedule inputs in, schedule inputs out.
expectTypeOf<NonNullable<RunProjectOptions['fileOrder']>>().toEqualTypeOf<Sequencer['sort']>()
// @ts-expect-error an order takes the files' schedule inputs, not discovered files
const badOrder: RunProjectOptions['fileOrder'] = (files: readonly DiscoveredFile[]) => files
void badOrder
// The lines each file runs at under file:line filters, by absolute path.
expectTypeOf(resolveLocations).returns.toEqualTypeOf<ReadonlyMap<string, readonly number[]>>()
// @ts-expect-error the working directory the filters' paths resolve from is needed
void resolveLocations(['/p/a.test.ts'], [])
expectTypeOf<'ORCH_LOCATION_FILE_NOT_FOUND'>().toExtend<OrchestratorErrorCode>()
expectTypeOf<OrchestratorError['file']>().toEqualTypeOf<string | undefined>()
expectTypeOf(shouldRunInBand).parameters.toEqualTypeOf<[InBandInput]>()
expectTypeOf<InBandInput['watch']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<InBandInput['policy']>().toEqualTypeOf<{
  readonly single: boolean
  readonly fastFileCount: number
  readonly slowMs: number
}>()
void runProject(project, { bus, fileFilters: [{ kind: 'regex', value: 'a' }], cwd: '/p' })
// @ts-expect-error a filter has a kind
void runProject(project, { bus, fileFilters: [{ value: 'a' }] })
// @ts-expect-error filters need the root and the working directory
void selectFiles([], [], { rootDir: '/p' })

// ---- The results cache.
expectTypeOf(createResultsCache).parameters.toEqualTypeOf<[dir: string]>()
expectTypeOf(createResultsCache).returns.toEqualTypeOf<ResultsCache>()
expectTypeOf(isProvinoCacheDir).returns.toEqualTypeOf<boolean>()
expectTypeOf(isProvinoCacheDir).toBeCallableWith('/root/.cache/provino')
// @ts-expect-error the directory is a path
isProvinoCacheDir(1)
expectTypeOf(defaultCacheDir).returns.toEqualTypeOf<string>()
expectTypeOf(defaultCacheDir).toBeCallableWith('/root', '/ci/cache')
expectTypeOf(defaultCacheDir).toBeCallableWith('/root')
// @ts-expect-error the cache directory is a path
expectTypeOf(defaultCacheDir).toBeCallableWith('/root', 1)
expectTypeOf<ResultsCache['get']>().toEqualTypeOf<
  (project: string, path: string) => FileHistory | undefined
>()
expectTypeOf<ResultsCache['write']>().toEqualTypeOf<() => Promise<void>>()
expectTypeOf<ResultsCache['prune']>().toEqualTypeOf<
  (project: string, keep: ReadonlySet<string>) => void
>()
declare const cache: ResultsCache
cache.record('web', 'a.test.ts', { durationMs: 1, failed: false, tests: 1, at: 0 })
// @ts-expect-error a history has all four fields
cache.record('web', 'a.test.ts', { durationMs: 1 })
cache.prune('web', new Set(['a.test.ts']))
// @ts-expect-error `keep` is the project's whole file set, a Set, not one path
cache.prune('web', 'a.test.ts')
// @ts-expect-error `prune` needs the project's name
cache.prune(new Set(['a.test.ts']))
// @ts-expect-error the directory is a path
createResultsCache()

// ---- The sequencer.
expectTypeOf(createHistorySequencer).returns.toEqualTypeOf<Sequencer>()
createHistorySequencer({ unknownFirst: true, shardFallback: 'sha1-slice' })
createHistorySequencer({ unknownFirst: false, shardFallback: 'path-slice' })
// @ts-expect-error unknownFirst has no default: it is the dialect's policy
createHistorySequencer({ shardFallback: 'sha1-slice' })
// @ts-expect-error neither has the shard fallback
createHistorySequencer({ unknownFirst: true })
// @ts-expect-error a boolean
createHistorySequencer({ unknownFirst: 'yes', shardFallback: 'sha1-slice' })
// @ts-expect-error the fallback is one of the two splits
createHistorySequencer({ unknownFirst: true, shardFallback: 'random' })

// ---- The pool.
expectTypeOf(createPool).parameters.toEqualTypeOf<[PoolOptions, PoolDeps]>()
expectTypeOf(createPool).returns.toEqualTypeOf<Pool>()
expectTypeOf(defaultMaxWorkers).returns.toEqualTypeOf<number>()
expectTypeOf<Pool['run']>().returns.toEqualTypeOf<Promise<PoolOutcome>>()
expectTypeOf<Pool['close']>().returns.toEqualTypeOf<Promise<void>>()
expectTypeOf<Pool['drain']>().toEqualTypeOf<() => void>()
expectTypeOf<Pool['cancelQueued']>().toEqualTypeOf<() => void>()
// T5.12: the running files are cancelled for the reasons a worker's `cancel` message carries.
expectTypeOf<Pool['cancelRunning']>().toEqualTypeOf<
  (reason: 'sigint' | 'bail' | 'watch-rerun') => void
>()
declare const somePool: Pool
somePool.cancelRunning('bail')
// @ts-expect-error not a reason a worker's `cancel` carries
somePool.cancelRunning('timeout')
// T9.5, T9.10: a worker's memory limit has a default; a second Ctrl+C is a force signal; a file's
// end can be acted on before the worker takes another.
expectTypeOf(defaultWorkerMemoryLimit).toEqualTypeOf<(maxWorkers: number) => number>()
expectTypeOf<PoolDeps['forceSignal']>().toEqualTypeOf<AbortSignal | undefined>()
expectTypeOf<FileRequest['onDone']>().toEqualTypeOf<((done: FileDone) => void) | undefined>()
// @ts-expect-error `onDone` takes the file's `fileDone` message
const wrongDone: FileRequest['onDone'] = (done: string) => void done
void wrongDone
// A worker's start cost: spawn to ready, and a cold start only when a first file paired with its
// warm time.
type Sizing = NonNullable<PoolDeps['sizing']>
expectTypeOf<NonNullable<Sizing['onStartCost']>>().toEqualTypeOf<
  (sample: StartCostSample, request: FileRequest) => void
>()
expectTypeOf<NonNullable<Sizing['startCost']>>().returns.toEqualTypeOf<StartCost | undefined>()
expectTypeOf<StartCostSample>().toEqualTypeOf<{
  readonly readyMs: number
  readonly coldMs?: number
}>()
const takesSample: Sizing['onStartCost'] = (sample) => void sample.coldMs
void takesSample
// @ts-expect-error a sample is an object, not a bare number of ms
const bareSample: Sizing['onStartCost'] = (ms: number) => void ms
void bareSample
expectTypeOf<FileRequest['warmMs']>().toEqualTypeOf<number | undefined>()
expectTypeOf<FileRequest['measuredMs']>().toEqualTypeOf<(() => number | undefined) | undefined>()
expectTypeOf<ResultsCache['recordStartCost']>().parameters.toEqualTypeOf<
  [keyId: string, sample: StartCostSample]
>()
// A done file says whether it was its worker's first; a recorded start cost is spawn to ready and,
// once a first file paired, a cold start.
expectTypeOf<Extract<PoolOutcome, { readonly type: 'done' }>['first']>().toEqualTypeOf<
  true | undefined
>()
expectTypeOf<ResultsCache['startCost']>().returns.toEqualTypeOf<StartCost | undefined>()
expectTypeOf<StartCost>().toEqualTypeOf<{ readonly readyMs: number; readonly coldMs?: number }>()
// @ts-expect-error a start cost needs its spawn to ready
const noReady: StartCost = { coldMs: 700 }
void noReady
expectTypeOf<ScheduleInput['coldStartMs']>().toEqualTypeOf<number | null | undefined>()
// @ts-expect-error a cold start hint is a number of ms, or null while none is learned
const badHint: ScheduleInput = { path: 'a', project: 'p', sizeBytes: 1, coldStartMs: 'x' }
void badHint
// The pool's error callback is told whether a worker was lost.
expectTypeOf<PoolErrorKind>().toEqualTypeOf<'worker-lost' | 'other'>()
expectTypeOf<NonNullable<PoolDeps['onError']>>().toEqualTypeOf<
  (error: unknown, kind: PoolErrorKind, workerId?: number) => void
>()
// @ts-expect-error the kind is a closed set
const lost: PoolErrorKind = 'crashed'
void lost
// A transport can cap the pool; the inline one does.
expectTypeOf<TransportFactory['maxWorkers']>().toEqualTypeOf<number | undefined>()
// ---- The transport for a pool kind.
expectTypeOf(transportFor).parameters.toEqualTypeOf<
  [kind: PoolKind, options: TransportForOptions]
>()
expectTypeOf(transportFor).returns.toEqualTypeOf<TransportFactory>()
transportFor('threads', { entry: '/w.ts', memoryLimitMb: 64 })
transportFor('forks', { entry: new URL('file:///w.ts'), execArgv: [] })
// @ts-expect-error the worker entry is required
transportFor('inline', {})
// @ts-expect-error a kind is forks, threads or inline
transportFor('processes', { entry: '/w.ts' })
// @ts-expect-error the thread's heap limit is a number of megabytes
transportFor('threads', { entry: '/w.ts', memoryLimitMb: '64' })
// A fork has the same limit (T9.5): `--max-old-space-size`.
transportFor('forks', { entry: '/w.ts', memoryLimitMb: 64 })

// ---- Open handles (T9.10).
expectTypeOf(collectOpenHandles).parameters.toEqualTypeOf<[OpenHandleOptions]>()
expectTypeOf(collectOpenHandles).returns.toEqualTypeOf<OpenHandleTracker>()
expectTypeOf<OpenHandleTracker['collect']>().returns.toEqualTypeOf<Promise<OpenHandle[]>>()
expectTypeOf<OpenHandleTracker['dispose']>().returns.toEqualTypeOf<void>()
// @ts-expect-error a tracker is not called: it has `collect` and `dispose`
collectOpenHandles({ roots: ['/project'] })()
collectOpenHandles({ roots: ['/project'] })
// @ts-expect-error the roots are required: without them nothing is the user's
collectOpenHandles({})
// @ts-expect-error roots are paths
collectOpenHandles({ roots: [1] })
// @ts-expect-error a pool is made with its options and what it needs from the run
createPool(poolOptions)
// @ts-expect-error `PoolDeps.transport` takes the kind and returns a factory
createPool(poolOptions, { ...poolDeps, transport: 'forks' })

// A pool outcome is a closed union: every case is handled, or the `never` check fails.
function describeOutcome(outcome: PoolOutcome): string {
  switch (outcome.type) {
    case 'done':
      expectTypeOf(outcome.workerId).toEqualTypeOf<number>()
      return `done on ${outcome.workerId}`
    case 'crashed':
      expectTypeOf(outcome.exit).toEqualTypeOf<WorkerExit>()
      return 'crashed'
    case 'failed':
      return 'failed'
    case 'start-failed':
      expectTypeOf(outcome.workerId).toEqualTypeOf<number>()
      expectTypeOf(outcome.exit).toEqualTypeOf<WorkerExit | undefined>()
      return 'start-failed'
    case 'aborted':
      return 'aborted'
    default:
      return outcome satisfies never
  }
}
describeOutcome({ type: 'aborted' })

// ---- The worker key.
expectTypeOf(workerKeyOf).returns.toEqualTypeOf<WorkerKey>()
expectTypeOf(sameWorkerKey).returns.toEqualTypeOf<boolean>()
workerKeyOf({
  project: 'web',
  pool: 'forks',
  isolation: 'registry',
  environment: 'node',
  environmentOptions: { url: 'http://localhost' },
  execArgv: [],
})
workerKeyOf({
  project: 'web',
  pool: 'forks',
  isolation: 'registry',
  environment: 'node',
  environmentOptions: {},
  execArgv: [],
  env: { TZ: 'UTC' },
})
expectTypeOf<Parameters<typeof workerKeyOf>[0]['pool']>().toEqualTypeOf<PoolKind>()
expectTypeOf<Parameters<typeof workerKeyOf>[0]['isolation']>().toEqualTypeOf<IsolationTier>()
const keyInput = {
  project: 'p',
  pool: 'forks',
  isolation: 'registry',
  environment: 'node',
  environmentOptions: {},
  execArgv: [],
} as const
// @ts-expect-error the pool is a kind
workerKeyOf({ ...keyInput, pool: 'processes' })
// @ts-expect-error the isolation is a tier
workerKeyOf({ ...keyInput, isolation: 'jail' })
// @ts-expect-error environment options are JSON values: a function can't be hashed or cloned
workerKeyOf({ ...keyInput, environmentOptions: { f: () => {} } })
// @ts-expect-error execArgv is part of the key
workerKeyOf({
  project: 'p',
  pool: 'forks',
  isolation: 'registry',
  environment: 'node',
  environmentOptions: {},
})

// At the `realm` tier a key names no project and no environment: one worker serves every project.
expectTypeOf<WorkerKey['project']>().toEqualTypeOf<string | undefined>()
expectTypeOf<WorkerKey['environment']>().toEqualTypeOf<string | undefined>()
expectTypeOf<WorkerKey['environmentOptionsHash']>().toEqualTypeOf<string | undefined>()
expectTypeOf<WorkerKey['pool']>().toEqualTypeOf<PoolKind>()
// A project that keeps workers of its own at the realm tier says so (V8 coverage).
expectTypeOf<WorkerKeyInput['ownWorkers']>().toEqualTypeOf<boolean | undefined>()
// The project a file belongs to, and the one a worker starts with, are identities.
expectTypeOf<FileJob['project']>().toEqualTypeOf<string | undefined>()
expectTypeOf<WorkerInit['project']>().toEqualTypeOf<string | undefined>()
const realmJob: FileJob = {
  file: '/a.test.js',
  fileId: 'a' as TaskId,
  updateSnapshots: 'none',
  project: 'web',
}
void realmJob
const badJob: FileJob = {
  ...realmJob,
  // @ts-expect-error a file's project is named by its identity, a string
  project: 3,
}
void badJob
// What a worker is sent with a project's first file crosses the link.
expectTypeOf<WorkerProject>().toExtend<CloneSafe<WorkerProject>>()
const sent: WorkerProject = { identity: 'web', config: {} as WorkerInit['config'], provided: {} }
void sent
// @ts-expect-error a project is sent with its config and what it was provided
const unsent: WorkerProject = { identity: 'web' }
void unsent

// ---- Dispatch.
expectTypeOf(createFileDispatch).returns.toEqualTypeOf<FileDispatch>()
expectTypeOf<FileDispatch['handle']>().returns.toEqualTypeOf<Promise<void>>()
// @ts-expect-error a dispatch is made for one file, with the bus and a handler for unhandled errors
createFileDispatch({ bus })

// ---- runProjects (D29): several resolved projects through one pool.
expectTypeOf(runProjects).parameters.toEqualTypeOf<
  [readonly ResolvedProject[], RunProjectOptions]
>()
expectTypeOf(runProjects).returns.toEqualTypeOf<Promise<RunSummary>>()
void runProjects([project, project], { bus, root: '/repo' })
// @ts-expect-error a list of projects, not one
void runProjects(project, { bus })
// @ts-expect-error the run's root is a path
void runProjects([project], { bus, root: 3 })
expectTypeOf<OrchestratorErrorCode>().toExtend<string>()
