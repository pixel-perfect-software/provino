// The coordinator's run (U3, minimal): discover the project's files, order them, push them
// through the pool, and report to the bus. The CLI, `run()` and config loading are `provino`'s.
import { realpath } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { pruneTransformCache, type ResolvedProject, withTransformCache } from '@provino/config'
import type { KnownMaps } from '@provino/coverage/node'
import { readIsolatePragma, reevaluatesExternals, scanNoneTierFile, tierFor } from '@provino/loader'
import { serializeError } from '@provino/rpc'
import { resolveUpdateMode } from '@provino/snapshot/node'
import type {
  AffectedSelection,
  CoverageSummary,
  FileFilter,
  FileHistory,
  FileInfo,
  FileJob,
  FileResult,
  IsolationTier,
  OpenHandle,
  OrchestratorPolicy,
  PoolKind,
  PoolOptions,
  RecyclePolicy,
  ReporterBus,
  RunEndReason,
  RunInfo,
  RunSummary,
  ScheduleInput,
  Sequencer,
  SerializedError,
  SerializedProjectConfig,
  TaskResult,
  TaskState,
  TimingsFile,
  TransportFactory,
  WorkerEvent,
  WorkerExit,
  WorkerKey,
  WorkerProject,
} from '@provino/types'
import { affectedCachePaths } from './affected/index.ts'
import { openRecordedGraph, type RecordedGraph } from './affected/recorded.ts'
import { keepFailed, selectAffected } from './affected/select.ts'
import { cacheDirectories, createResultsCache, type ResultsCache } from './cache.ts'
import type { RunCoverageHooks } from './coverage.ts'
import { createDepsTable, type DepsTable } from './deps-table.ts'
import { type DiscoveredFile, discoverFiles } from './discover.ts'
import { discoverByRules } from './discover-rules.ts'
import { createFileDispatch, createIdleDispatch } from './dispatch.ts'
import { OrchestratorError } from './errors.ts'
import { isRunSignal, RUN_SIGNALS } from './exit-code.ts'
import { fileIdOf, relativePosix } from './file-id.ts'
import {
  configProvided,
  type GlobalSetupRun,
  providedFor,
  type RunGlobalHooks,
  runGlobalSetup,
} from './global-setup.ts'
import { shouldRunInBand } from './in-band.ts'
import { createInlineSnapshotWrites, withInlineSnapshots } from './inline-snapshots.ts'
import { configHash, hashOf, type WorkerKeyInput, workerKeyId, workerKeyOf } from './key.ts'
import { learnExternals, readLearnedExternals } from './learned-externals.ts'
import { prepareObsoleteSnapshotCleanup } from './obsolete-snapshots.ts'
import { collectOpenHandles, type OpenHandleTracker } from './open-handles.ts'
import {
  createPool,
  defaultMaxWorkers,
  type Pool,
  type PoolDeps,
  type PoolOutcome,
} from './pool.ts'
import { resolveLocations, selectFiles } from './select.ts'
import { createHistorySequencer } from './sequencer.ts'
import { checkShard, listHashOf, type ShardSpec, shardFiles } from './shard.ts'
import {
  keyStartCostMs,
  nextHistory,
  pairsColdStart,
  plannedPerKey,
  predictedTime,
} from './sizing.ts'
import {
  mergedSnapshots,
  type SnapshotMember,
  snapshotMember,
  snapshotsFailRun,
} from './snapshot-members.ts'
import { mergeTimings, readTimings, TIMINGS_FILE_NAME, writeTimings } from './timings.ts'
import type { TransformServiceReport, TransformServices } from './transform-service/services.ts'
import { transportFor } from './transport/for-kind.ts'
import { describeExit, type TransformChannelSource } from './transport/shared.ts'
import {
  BATCH,
  mapInBatches,
  messageOf,
  passesWithNoTests,
  type TransformClientFor,
} from './util.ts'

/** `orchestrator.inBand` that never puts a run in band by itself. */
const NO_AUTOMATIC_IN_BAND = { single: false, fastFileCount: 0, slowMs: 0 } as const

/** Track 9: how long a worker may take to say `ready`, and to stop before it is killed. */
const START_TIMEOUT_MS = 30_000
const TEARDOWN_TIMEOUT_MS = 10_000

/**
 * The pool's settings a run can override; the rest come from the project's policy.
 * @public
 */
export interface RunPoolOptions {
  /**
   * Default `policy.orchestrator.pool.default`. Naming a kind also turns off the policy's automatic
   * choice to run in band (`orchestrator.inBand`): the caller has chosen, unless
   * `automaticInBand` says otherwise. `runInBand` and `detectOpenHandles` still run in band.
   */
  readonly kind?: PoolKind
  /**
   * Whether the policy's `orchestrator.inBand` may still put the run in band. Default: only when
   * no `kind` is named. `true` makes `kind` the pool to use when the run is not in band (Jest's
   * `--workerThreads`, which `shouldRunInBand` never reads); `false` turns the choice off even
   * without a `kind`.
   */
  readonly automaticInBand?: boolean
  /**
   * Default `defaultMaxWorkers()`. The transport can cap it: an `inline` pool ignores it and runs
   * exactly one worker (`--runInBand`; see `TransportFactory.maxWorkers`).
   */
  readonly maxWorkers?: number
  /**
   * When a worker is replaced (`RecyclePolicy`). The memory limit defaults to
   * `defaultWorkerMemoryLimit` (`max(512 MiB, 25% of the machine's, or the container's, memory
   * / maxWorkers)`); `Number.POSITIVE_INFINITY` turns the check off.
   */
  readonly recycle?: RecyclePolicy
  readonly startTimeoutMs?: number
  readonly teardownTimeoutMs?: number
  /**
   * Node flags for the workers (forks and threads). Default: this process's, for the pool key. A
   * thread leaves out those of this process's own flags it refuses (V8 and process-wide flags,
   * which apply to every thread already); see `ThreadsTransportOptions.execArgv`.
   */
  readonly execArgv?: readonly string[]
  /**
   * Variables Node reads when a forked worker starts, that no test may see (`NODE_COMPILE_CACHE`,
   * for the bin's compile cache; Jest sets none): in the fork's spawn environment, removed from its
   * own `process.env` before any file loads. Forks only. See `ForksTransportOptions.startupEnv`.
   */
  readonly startupEnv?: Readonly<Record<string, string>>
  /**
   * Variables set for the forked and threaded workers on top of this process's, which tests do see
   * (a dialect's, such as Vitest's `VITEST_MODE`, which its pool gives only its workers). An inline
   * worker shares this process's environment and gets none of them. Default: none.
   */
  readonly workerEnv?: Readonly<Record<string, string>>
  /**
   * The most one test file may run, in ms. A worker still on a file after it is killed and the
   * file fails with the worker's exit `{ type: 'timeout', phase: 'file' }`. Default: none (Jest
   * has none either: a synchronous loop in a test hangs it too). An inline worker shares this
   * process, so a synchronous hang can't be stopped, and an asynchronous one only loses its link.
   */
  readonly fileTimeoutMs?: number
  /**
   * The old-generation heap limit of each worker, in MB: a fork gets `--max-old-space-size`, a
   * thread `resourceLimits`. A worker that goes over it fails its file with `{ type: 'oom' }`.
   * Default: V8's.
   */
  readonly heapLimitMb?: number
}

/**
 * The memory a worker may hold before it is replaced, by default: `max(512 MiB, 25% of the
 * memory available to the process / maxWorkers)`, the memory being the container's cap
 * (`process.constrainedMemory()`) or else the machine's (Track 9 §Pool 3). A cap is never more
 * than the machine has: a cgroup with no limit reports about 2^64 bytes.
 * @public
 */
export function defaultWorkerMemoryLimit(maxWorkers: number): number {
  const machine = totalmem()
  const constrained: unknown = process.constrainedMemory()
  const available =
    typeof constrained === 'number' && constrained > 0 ? Math.min(constrained, machine) : machine
  return Math.max(512 * 1024 * 1024, Math.floor((0.25 * available) / Math.max(1, maxWorkers)))
}

/**
 * Options for `runProject`.
 * @public
 */
export interface RunProjectOptions {
  /** Every event of the run goes through it. */
  readonly bus: ReporterBus
  readonly pool?: RunPoolOptions
  /**
   * The results cache that orders the run and records it. Omitted: the one in
   * `<rootDir>/node_modules/.cache/provino`. `false`: none, so the run neither reads nor writes
   * history. A run prunes the project's history of files it did not discover (see `prune`).
   */
  readonly cache?: ResultsCache | false
  /** Run only tests whose full name matches (`-t`). Validated once, here, before anything starts. */
  readonly testNamePattern?: string
  /** Rewrite the snapshots that differ (`-u`). Default `false`: new ones are written, unless this is a CI run. */
  readonly update?: boolean
  /**
   * `--passWithNoTests`; absent: each project's `orchestrator.passWithNoTests`. A run that finds no
   * file passes (`exitCodeFor` reads it too) and, under `noTestsFile:
   * 'fail-unless-pass-with-no-tests'`, so does a file that declares no test.
   */
  readonly passWithNoTests?: boolean
  /** Where the policy's snapshot update variable is read (Vitest's `UPDATE_SNAPSHOT`). Default: `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /**
   * Run only the files these filters keep (`selectFiles`). A filtered run still discovers every
   * file, so the results cache is pruned against the whole set and keeps the history of the
   * files it did not run.
   */
  readonly fileFilters?: readonly FileFilter[]
  /**
   * The order each project's files are queued in, in place of the sequencer's `sort` (a dialect's
   * random file order): it gets the project's files in discovery order (sorted by path) and must
   * return each of them once, else the run is `ORCH_BAD_OPTION`. Called once per project, since
   * workers change project only at a boundary.
   */
  readonly fileOrder?: Sequencer['sort']
  /**
   * A project's own say over which of its files run, after `fileFilters` and before the shard
   * (Jest's `--filter`): it gets the project (the object the caller passed, so it can key what it
   * remembers by it) and the files the filters kept, with their absolute paths, and returns the
   * ones that run. It is called once per project. It decides nothing about the history, which is
   * still pruned against the whole discovered set. A rejection ends the run before anything starts.
   */
  readonly fileFilter?: (
    project: ResolvedProject,
    files: readonly DiscoveredFile[],
  ) => Promise<readonly DiscoveredFile[]> | readonly DiscoveredFile[]
  /**
   * Run in band: the files run one at a time in this process (the `inline` pool), and a test's
   * `console` still reaches the reporters as events (Jest's `-i`, `--runInBand`). The policy's
   * `orchestrator.inBand` can also put a small run in band by itself, and `detectOpenHandles`
   * always does.
   */
  readonly runInBand?: boolean
  /**
   * Run only the tests this selection reaches (`--findRelatedTests`, `-o`), per project after
   * discovery. When set, `fileFilters` are not applied: Jest ignores path patterns in related
   * mode. A project's own affected index decides (`@provino/orchestrator`'s `createAffectedIndex`).
   */
  readonly selection?: AffectedSelection
  /**
   * Keep only the files that failed (`--onlyFailures`), after the sort: `'history'` takes them
   * from the results cache (`FileHistory.failed`; a run with no cache is `ORCH_BAD_OPTION`), or a set
   * of absolute paths names them. It is applied after the shard, and the results cache is still
   * pruned against every discovered file, so the history of the files left out stays.
   */
  readonly onlyFailures?: 'history' | ReadonlySet<string>
  /** Where an exact-path filter that is relative starts. Default: this process's directory. */
  readonly cwd?: string
  /**
   * Where the workers' own stdout goes (a fork's or thread's direct write to fd 1; not the
   * tests' `console`, which is an event). Default: this process's. A caller that prints
   * machine-readable output on its own stdout passes its stderr here. An inline worker shares
   * this process, so its direct writes reach the process's stdout whatever this says.
   */
  readonly stdout?: NodeJS.WritableStream
  /** Where the workers' own stderr goes (a crash's last words). Default: this process's. */
  readonly stderr?: NodeJS.WritableStream
  /** The worker entry, a `file:` URL or an absolute path. Default: `@provino/orchestrator/worker/main`. */
  readonly entry?: string | URL
  /**
   * Aborting stops the run: no file starts, and the workers running files are killed. A file that
   * had started ends as a failure (`file:end`, one error naming the interruption, in the summary);
   * a file that had not is not reported (no `file:start` or `file:end`, not in the summary). The
   * run ends with `reason: 'interrupted'`, `'terminated'` when the signal was aborted with the
   * reason `'SIGTERM'` (`controller.abort('SIGTERM')`) and `'hangup'` for `'SIGHUP'`: the bin's exit
   * codes 130, 143 and 129 (`RUN_SIGNALS`).
   */
  readonly signal?: AbortSignal
  /**
   * Aborting it kills every worker at once, the ones still stopping gracefully included, so the
   * run ends without waiting for a slow teardown: the second Ctrl+C. It also aborts the run, as
   * `signal` does.
   */
  readonly forceSignal?: AbortSignal
  /**
   * End the run once this many tests have failed (`--bail`). When it is checked is the policy's
   * `orchestrator.bail.checkAfter` (the first project's): after each file (Jest: the files that
   * have ended are all reported, the others are never started, the files still running are killed
   * and, as in Jest, not reported, and the run ends `failed`), or after each test (the neutral
   * policy and Vitest: no file starts, and the files running are cancelled: each stops its
   * running test, skips the rest as `cancelled`, and is reported with what it ran).
   */
  readonly bail?: { readonly count: number }
  /**
   * A file may belong to one project only: when two projects discover the same file (before
   * `fileFilters`, `fileFilter` or a selection narrow anything) the run is refused as
   * `ORCH_OVERLAPPING_PROJECTS`, naming the projects and the files, before `run:start`. Default
   * `false`: Jest runs a file once in each project that matches it (`runPath` tells the runs
   * apart). A watch session checks again on every run.
   */
  readonly uniqueFiles?: boolean
  /**
   * Report what is still open after the last file, and where it was made (`--detectOpenHandles`).
   * It needs the files to run in this process, so the pool is `inline` whatever `pool.kind` says.
   * The handles are `RunSummary.openHandles`.
   */
  readonly detectOpenHandles?: boolean
  /** `RunInfo.root` of a run over several projects (Jest's config `rootDir`). Default: the first project's root. */
  readonly root?: string
  /**
   * Run only shard `index` of `count` of the files (`--shard=index/count`, 1-based): after the file
   * filters, across every project, as Jest shards one list. With any time in the timings file, the
   * shard is a contiguous run of the path-sorted files cut by predicted time; with none, the first
   * project's `orchestrator.shard.fallback` splits them (Jest's sha1 split under the Jest dialect).
   * The results cache is untouched by what the shard leaves out.
   */
  readonly shard?: ShardSpec
  /**
   * The committed timings file (`provino.timings.json`, T9.6): what `shard` cuts by, and what
   * `update` writes. Read only when the run shards or updates.
   */
  readonly timings?: {
    /** Where it is. Default: `provino.timings.json` in the run's root. */
    readonly file?: string
    /**
     * Write each file this run ran, with its time, into the file after the run (`--update-timings`),
     * keeping every other entry, and dropping the entries of files that no longer exist when the run
     * saw every file (no file filter). A run that is cut short writes the files that ended. A file
     * that already is there but isn't a timings file is replaced. A run with a `testNamePattern`
     * writes nothing (it times some of each file's tests, not the files) and says so on stderr. It
     * can't be combined with `shard` (`ORCH_BAD_OPTION`): shards that run one after another in one
     * checkout would each read the timings the last one wrote, and cut the files differently.
     */
    readonly update?: boolean
  }
  /**
   * Hooks of the run itself, beside the projects': Jest's root `globalSetup` and
   * `globalTeardown`, which a config with `projects` keeps in its global config (T9.15). Each runs
   * after the projects' own, once per path no project names, with the config of the first project
   * in the sequenced order. They run only when some project has a file to run.
   */
  readonly globalSetup?: RunGlobalHooks
  /**
   * What the run tells its caller about its coverage (B23b). Coverage itself is on when a project's
   * worker config has a `coverage` block: the workers' `coverage` events are kept as they arrive
   * (Istanbul's per file, V8's once per worker), the files no test loaded are added, and the merged
   * map, moved back to the sources, is `RunSummary.coverage` before `run:end`.
   */
  readonly coverage?: RunCoverageHooks
  /**
   * Called once when the run ends, with what each transform service did (a test reads it). The
   * services have not been closed yet.
   * @internal
   */
  readonly onTransformServices?: (report: readonly TransformServiceReport[]) => void
  /**
   * Collect each file and report what its tests would do, running none (Jest's `--collectTests`):
   * no global setup or teardown runs, no hook or test body runs, no snapshot is written, and the
   * results cache and the timings file are left as they were.
   */
  readonly collectOnly?: boolean
  /**
   * Which projects check, after each of their files, that its environment can be collected (Jest's
   * `detectLeaks`, a project key): a file that holds it fails whole (`FileResult.leaks`, its
   * tests discarded). A project it names with isolation `none`, whose files share one registry
   * for the worker's life, is refused (`ORCH_BAD_OPTION`); the others are not asked.
   */
  readonly detectLeaks?: (project: ResolvedProject) => boolean
  /** Report each file's heap after it ran (Jest's `--logHeapUsage`): `FileResult.heapUsedBytes`. */
  readonly logHeapUsage?: boolean
}

/**
 * What the results cache keys a project's history by: its name and a short hash of what makes
 * the config different (root, include, exclude, and a dialect reader's discovery rules), so two
 * configs without a name in one root don't prune each other's history.
 * @public
 */
export function projectCacheKey(project: ResolvedProject): string {
  const identity = hashOf([
    project.rootDir,
    [...project.include].sort(),
    [...project.exclude].sort(),
    // A dialect reader's rules (roots, patterns) find other files than the globs do.
    project.discovery === null
      ? null
      : [
          project.discovery.roots,
          project.discovery.extensions,
          project.discovery.includePatterns.kind,
          project.discovery.includePatterns.patterns,
          project.discovery.excludePatterns,
          project.discovery.crawlIgnorePatterns,
        ],
  ])
  return `${project.name}#${identity.slice(0, 8)}`
}

/**
 * Gives each file that more than one project of the run runs (two projects sharing a root and
 * matching the same file) a `runPath` that names its project, so a reporter keyed by path (the
 * normalized-json ids) keeps one entry per run of it.
 */
function qualifyDuplicatePaths(queue: readonly QueuedFile[]): QueuedFile[] {
  const counts = new Map<string, number>()
  for (const { info } of queue) {
    const key = info.runPath ?? info.path
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return queue.map((entry) => {
    const key = entry.info.runPath ?? entry.info.path
    if ((counts.get(key) ?? 0) < 2) return entry
    return { ...entry, info: { ...entry.info, runPath: `${key}#${entry.member.identity}` } }
  })
}

/**
 * Every test file the project has: by the dialect reader's rules when it gave some, else by the
 * config's `include` and `exclude` globs.
 * @public
 */
export function discoverProject(project: ResolvedProject): Promise<readonly DiscoveredFile[]> {
  const { discovery } = project
  return discovery === null
    ? discoverFiles({
        rootDir: project.rootDir,
        include: project.include,
        exclude: project.exclude,
      })
    : discoverByRules({
        rootDir: project.rootDir,
        discovery,
        globMatchesOn: project.policy.orchestrator.globMatchesOn,
      })
}

/** How many shared files an overlap message names before it counts the rest. */
const OVERLAP_FILES_SHOWN = 3

/**
 * Refuses a run in which one file was discovered by two projects (`RunProjectOptions.uniqueFiles`).
 * Each project's root is resolved to its real path once and its files are keyed under it, so a
 * root that is a symlink into another project's tree still meets that project's files (a symlinked
 * directory inside a root is not followed here). The first pair that shares a file is named, with
 * up to three of the files (relative to the first project's root) and a count of the rest. An
 * unnamed project is its 1-based place in the list.
 */
async function assertNoSharedFiles(
  everyFile: readonly {
    readonly member: Member
    readonly everything: readonly DiscoveredFile[]
  }[],
): Promise<void> {
  const roots = await Promise.all(
    everyFile.map(({ member }) =>
      realpath(member.project.rootDir).catch(() => member.project.rootDir),
    ),
  )
  const label = (index: number): string => {
    const { name } = everyFile[index]?.member.project ?? { name: '' }
    return JSON.stringify(name === '' ? `#${String(index + 1)}` : name)
  }
  const owners = new Map<string, number>()
  for (const [index, { everything }] of everyFile.entries()) {
    const root = roots[index] ?? ''
    let owner: number | undefined
    const paths: string[] = []
    for (const file of everything) {
      const real = join(root, file.relativePath)
      const first = owners.get(real)
      if (first === undefined) owners.set(real, index)
      else if (owner === undefined || owner === first) {
        owner = first
        paths.push(real)
      }
    }
    if (owner === undefined) continue
    const named = paths
      .slice(0, OVERLAP_FILES_SHOWN)
      .map((path) => relative(roots[owner] ?? '', path))
    const more = paths.length - named.length
    throw new OrchestratorError(
      'ORCH_OVERLAPPING_PROJECTS',
      `projects ${label(owner)} and ${label(index)} both run ${named.join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}: give their include globs no file in common`,
    )
  }
}

/** `new RegExp` with the policy's flags, once; the workers get the string. */
function checkPattern(pattern: string | undefined, flags: string): void {
  if (pattern === undefined) return
  try {
    new RegExp(pattern, flags)
  } catch (error) {
    throw new OrchestratorError(
      'ORCH_BAD_PATTERN',
      `The test name pattern ${JSON.stringify(pattern)} is not a valid regular expression: ${messageOf(error)}`,
      { cause: error },
    )
  }
}

/** A discovered file with the identity the bus knows it by. */
interface QueuedFile {
  readonly member: Member
  readonly info: FileInfo
  readonly file: DiscoveredFile
  /** The worker key this file's worker has: its project's, at the file's isolation tier. */
  readonly key: WorkerKey
  /** The path `provino.timings.json` knows the file by: relative to the run's root. */
  readonly timingsPath: string
  /**
   * How long the file is predicted to take, in ms (D301): `predictedTime` of its history (its warm
   * time, else a usable duration: not from a partial run, not failed), else its time in the timings
   * file; none without either.
   */
  readonly predictedMs?: number
  /** Its history's warm time, in ms (D301): what its time as a worker's first file pairs with. */
  readonly warmMs?: number
}

/**
 * What the policy decides about a file once it has ended, with what the file's events showed: how
 * many tests ended `todo` (`todoOnlyFile`, DV50) and how many it collected (`noTestsFile`).
 */
interface FileRules {
  readonly ended: number
  readonly collected: number
  /** The worker's runner failed the file after it ran (`FileDispatch.runnerFailed`). */
  readonly runnerFailed: boolean
  /** The errors the worker's runner charged to the file (`FileDispatch.runnerErrors`). */
  readonly runnerErrors: readonly SerializedError[]
  /** An error was charged to the file after its `file-end` (`FileDispatch.failedAfterEnd`). */
  readonly failedAfterEnd: boolean
  readonly todoOnlyFile: 'pass' | 'skip'
  /** Whether a file that declares no test fails: `noTestsFile` with `passWithNoTests` applied. */
  readonly failsWithNoTests: boolean
}

/**
 * A file's state for reporters, decided here once (the reporters, the results cache and
 * `normalized-json` all read it): `todo` and `queued` ran nothing (`skip`), `running` never
 * finished (`fail`), and a `skip` file with a test that ended `todo` is the policy's
 * `todoOnlyFile` (Jest passes it, DV50).
 */
function stateOf(state: TaskState, rules: FileRules): FileResult['state'] {
  switch (state) {
    case 'pass':
    case 'fail':
      return state
    case 'skip':
    case 'todo':
    case 'queued':
      return rules.ended > 0 ? rules.todoOnlyFile : 'skip'
    case 'running':
      return 'fail'
    default:
      return state satisfies never
  }
}

/**
 * Whether a file that declares no test fails (`noTestsFile`): always under `fail`, and under
 * `fail-unless-pass-with-no-tests` unless the run passes with no tests, the option first and the
 * project's `passWithNoTests` otherwise (as `exitCodeFor` reads it).
 */
function failsWithNoTests(
  orchestrator: Pick<OrchestratorPolicy, 'noTestsFile' | 'passWithNoTests'>,
  passWithNoTests: boolean | undefined,
): boolean {
  switch (orchestrator.noTestsFile) {
    case 'fail':
      return true
    case 'fail-unless-pass-with-no-tests':
      return !passesWithNoTests(passWithNoTests, orchestrator)
    case 'pass':
      return false
    default:
      return orchestrator.noTestsFile satisfies never
  }
}

/**
 * The error of a file that declares no test and fails for it: Provino's own text. A dialect with a
 * wording of its own replaces it (the Jest dialect's result builder does, for any file that loaded
 * and has no test result).
 */
const NO_TESTS_ERROR: SerializedError = {
  name: 'Error',
  message: 'The file declares no tests',
  code: 'ORCH_NO_TESTS',
}

function crashError(file: FileInfo, exit: WorkerExit): SerializedError {
  return {
    name: 'WorkerCrash',
    message: `The worker running ${file.path} exited: ${describeExit(exit)}`,
    code: 'ORCH_WORKER_EXITED',
  }
}

/** A project with the run's seed in its worker config. */
type SeededProject = Omit<ResolvedProject, 'config'> & { readonly config: SerializedProjectConfig }

/**
 * The project's loader config with the node_modules files its workers learned to evaluate per
 * file in earlier runs (D127), from its history in `cache` under `cacheProject` (the key the run
 * also writes them under), as absolute paths. Unchanged when the policy doesn't ask for it or
 * nothing was learned.
 */
function withLearnedExternals(
  project: ResolvedProject,
  cache: ResultsCache | undefined,
  cacheProject: string,
  versions: Map<string, string>,
): SerializedProjectConfig['loader'] {
  const loader = project.config.loader
  if (cache === undefined || !reevaluatesExternals(project.policy.module)) return loader
  const learned = readLearnedExternals(cache, cacheProject, project.rootDir, versions)
  if (learned.length === 0) return loader
  return { ...loader, reevaluate: learned }
}

/** One project of a run, with what the run decided for it once. */
interface Member {
  readonly project: SeededProject
  /** The results cache's key for the project's history. */
  readonly cacheProject: string
  /**
   * What names the project inside this run (the worker key, the file ids): its `name`, or
   * `name#hash` of its finished config when another project has the same name, and `@index` after
   * that when another one's config is byte-identical.
   */
  readonly identity: string
  /** The project's place in the run's `projects` (0-based): what a reporter keys its config by. */
  readonly projectIndex: number
  /** The project asks for the leak check after each of its files (`RunProjectOptions.detectLeaks`). */
  readonly detectLeaks: boolean
  /** What the project's files reported, its update mode and its policy. */
  readonly snapshots: SnapshotMember
  readonly cache: ResultsCache | undefined
  /** What the project's workers are keyed by, before the isolation tier of a file is added. */
  keyInput: Omit<WorkerKeyInput, 'isolation'>
  /** The worker key of each tier a file of this project runs at. */
  readonly keys: Map<IsolationTier, WorkerKey>
  /**
   * What the project's workers are given (`WorkerInit.provided`): its own config values, checked
   * before any global setup runs, then everything `providedFor` merges once the setup has run.
   */
  provided: Readonly<Record<string, unknown>>
}

/**
 * What a watch session lends each of its runs (B23c, T9.11): its pool, which outlives the run, and
 * what must stay the same from one run to the next for a warm worker to serve it.
 * @internal
 */
export interface RunHost {
  /**
   * The session's pool, bound to this run's callbacks until the run ends. What the run does with
   * it: `drain` does nothing (the workers stay for the next run), `cancelQueued` and `close` give up
   * what this run asked for and kill its running files (`Pool.interrupt`), and the run's `signal`
   * does the same.
   */
  readonly attach: (deps: RunPoolDeps) => Pool
  /** The pool kind of every run of the session, decided once: a watch run is never put in band by itself. */
  readonly kind: PoolKind
  /** The session's pool is `inline` because the caller asked to run in band: its console is captured. */
  readonly inBand: boolean
  /** The seed a project with none gets, the same for every run: a warm worker keeps the one it booted with. */
  readonly seed: number
  /** The results caches by directory, made once for the session. */
  readonly caches: Map<string, ResultsCache>
  /** Each lockfile's hash by path, read once for the session. */
  readonly lockfileHashes: Map<string, string>
  /**
   * Each worker's table of the module paths its `deps` events named: a worker names a path once in
   * its life, so a warm worker's table must outlive the run. The session drops a table when its
   * worker exits.
   */
  readonly depsTables: Map<number, DepsTable>
  /**
   * Each worker's Istanbul maps, as `createRawCoverageStore` keeps them: a worker sends a file's
   * maps once in its life, so a warm worker's must outlive the run. The session drops a worker's
   * entry when it exits.
   */
  readonly coverageMaps: Map<number, KnownMaps>
  /** The files `selection` reaches in a project, from the session's own affected index. */
  readonly selectAffected: (
    project: { readonly projectIndex: number; readonly cacheProject: string },
    everything: readonly DiscoveredFile[],
    selection: AffectedSelection,
    recorded: RecordedGraph | undefined,
  ) => Promise<readonly DiscoveredFile[]>
  /** The recorded graph at `path`, opened once for the session, so its affected index reads the one each run writes. */
  readonly openRecordedGraph: (path: string) => Promise<RecordedGraph>
  /**
   * Retires every worker and resolves once all have exited. A run whose coverage is V8's asks, before
   * its files and after them: a worker sends its V8 take as it stops, so a warm worker would bring
   * an earlier run's files into this one.
   */
  readonly stopWorkers: () => Promise<void>
  /**
   * Retires the workers of these projects (by identity) and resolves once they have exited. A run
   * asks for every project Node's own `import()` loads (`module.engine: 'native'`), before its
   * files: Node's module cache can't forget a module, so a warm worker would keep an earlier run's
   * module state and grow with every run.
   */
  readonly retireProjects: (identities: ReadonlySet<string>) => Promise<void>
  /** The changed paths a worker has not been told about, which go with its next file. */
  readonly staleModules: (workerId: number) => readonly string[]
  /**
   * What each project that runs files this run is provided (`WorkerInit.provided`), by the project's
   * identity, before any file is asked for: a warm worker booted with an earlier run's values, so
   * the session replaces a project's workers when its values differ.
   */
  readonly onProvided: (provided: ReadonlyMap<string, Readonly<Record<string, unknown>>>) => void
  /**
   * The session's transform services: the first run that has a project with transformers starts
   * them, the later runs reuse them, and a change to a `package.json` or a lockfile empties it (the
   * session closes the old ones), so the next run starts new ones.
   */
  readonly transformServices: { current: TransformServices | undefined }
}

/**
 * What a run gives the pool it runs on: `PoolDeps` without the transport, which a session's pool
 * already has.
 * @internal
 */
export type RunPoolDeps = Omit<PoolDeps, 'transport'>

/**
 * The transport factory and the pool's options a run's settings ask for, for `kind`: what
 * `runProjects` makes its pool from, and a watch session its one pool.
 * @internal
 */
export function poolSettings(
  options: Pick<RunProjectOptions, 'pool' | 'entry' | 'stdout' | 'stderr'>,
  kind: PoolKind,
  transformServices?: () => TransformChannelSource | undefined,
): {
  readonly factory: TransportFactory
  readonly poolOptions: PoolOptions
  readonly exitWritesData: () => boolean
} {
  const startTimeoutMs = options.pool?.startTimeoutMs ?? START_TIMEOUT_MS
  const teardownTimeoutMs = options.pool?.teardownTimeoutMs ?? TEARDOWN_TIMEOUT_MS
  const execArgv = options.pool?.execArgv
  const factory = transportFor(kind, {
    entry: options.entry ?? import.meta.resolve('@provino/orchestrator/worker/main'),
    startTimeoutMs,
    teardownTimeoutMs,
    ...(options.stdout === undefined ? {} : { stdout: options.stdout }),
    ...(options.stderr === undefined ? {} : { stderr: options.stderr }),
    ...(execArgv === undefined ? {} : { execArgv }),
    ...(options.pool?.startupEnv === undefined ? {} : { startupEnv: options.pool.startupEnv }),
    // Merged over the live `process.env` when each worker spawns, not copied here: a global setup
    // runs after the pool is made, and what it sets must reach the workers.
    ...(options.pool?.workerEnv === undefined ? {} : { workerEnv: options.pool.workerEnv }),
    ...(options.pool?.heapLimitMb === undefined ? {} : { memoryLimitMb: options.pool.heapLimitMb }),
    ...(transformServices === undefined ? {} : { transformServices }),
  })
  // The transport can cap the workers, whatever is asked for: an inline pool runs one.
  const maxWorkers = Math.min(
    options.pool?.maxWorkers ?? defaultMaxWorkers(),
    factory.maxWorkers ?? Number.POSITIVE_INFINITY,
  )
  const recycle: RecyclePolicy = {
    ...options.pool?.recycle,
    memoryLimitBytes:
      options.pool?.recycle?.memoryLimitBytes ?? defaultWorkerMemoryLimit(maxWorkers),
  }
  const fileTimeoutMs = options.pool?.fileTimeoutMs
  // A worker's environment is this process's, read when it spawns, under `workerEnv` and `startupEnv`.
  const exitWritesData = (): boolean =>
    (options.pool?.startupEnv?.NODE_V8_COVERAGE ??
      options.pool?.workerEnv?.NODE_V8_COVERAGE ??
      process.env.NODE_V8_COVERAGE ??
      '') !== ''
  return {
    factory,
    exitWritesData,
    poolOptions: {
      kind,
      maxWorkers,
      recycle,
      teardownTimeoutMs,
      startTimeoutMs,
      ...(fileTimeoutMs === undefined ? {} : { fileTimeoutMs }),
    },
  }
}

/**
 * Runs a project's test files and reports to the bus, and resolves with the summary: `runProjects`
 * over one project.
 *
 * A bad option rejects (`ORCH_BAD_PATTERN`, `ORCH_NOT_IMPLEMENTED`, a bad worker entry) before the
 * bus hears of the run. A run that finds no files emits `run:start` and `run:end` and nothing
 * between. Otherwise: `run:start`, a `file:queued` per file in the sequencer's order, the files
 * through the pool, and `run:end` once every worker has exited and the cache is written.
 *
 * **Every `file:start` is followed by exactly one `file:end`, and a `file:end` never comes without
 * its `file:start`.** A file that is cut off by an abort gets its `file:end` (a failure) and is in
 * the summary; one that had not started gets neither event and is not in it. `summary.files` is in
 * queue order, `unhandled` holds every unhandled error of the run, and `reason` is `interrupted`
 * after an abort, else `failed` when a file failed or (with `fail-run`) an error went unhandled.
 *
 * If something throws after `run:start`, the pool is closed, the bus gets `error(…, 'coordinator')`
 * and a `run:end` with `reason: 'failed'`, and the error propagates.
 * @public
 */
export function runProject(
  project: ResolvedProject,
  options: RunProjectOptions,
): Promise<RunSummary> {
  return runProjects([project], options)
}

/**
 * Runs several projects through one pool (D29, as Jest's `projects` do): one bus, one `maxWorkers`
 * for the whole run, one `run:start` and one `run:end`. Each worker is bound to one project at
 * `WorkerInit` (its config, environment and isolation), so a file goes to a worker of its own
 * project. The files are queued project by project in the config's order, each project's by the
 * sequencer, so workers change project only at a boundary; a worker whose project has no file left
 * is stopped as soon as it is idle (the pool's `drain`), or when a file of another project needs
 * its slot. Everything else is `runProject`'s: the pattern, the results cache (one history per
 * project), the snapshot mode, the file filters, abort, the pairing of `file:start` and `file:end`.
 *
 * What is run-wide takes the first project's value: the pool kind, `unhandledErrors`, the exit
 * policy and the snapshot summary's mode.
 * @public
 */
export function runProjects(
  projects: readonly ResolvedProject[],
  options: RunProjectOptions,
): Promise<RunSummary> {
  return runProjectsOn(projects, options, undefined)
}

/**
 * `runProjects`, on a watch session's pool when `host` is given (B23c): the pool is the session's,
 * kept warm after the run, and the run is never put in band by itself (Jest's `shouldRunInBand`
 * says no under `--watch`, testSchedulerHelper.ts L36-38).
 * @internal
 */
export async function runProjectsOn(
  projects: readonly ResolvedProject[],
  options: RunProjectOptions,
  host: RunHost | undefined,
): Promise<RunSummary> {
  const { bus, signal } = options
  const [first] = projects
  if (first === undefined) {
    throw new OrchestratorError('ORCH_NO_PROJECTS', 'A run needs at least one project.')
  }
  const { orchestrator } = first.policy
  for (const project of projects) {
    checkPattern(options.testNamePattern, project.policy.core.testNamePatternFlags)
  }
  // The pool kind the options and the policy ask for. A run that goes in band is decided once the
  // files are known (below): `kind` is then `inline`, the pool is made again, and the workers' keys
  // are made against it.
  let kind: PoolKind = host?.kind ?? options.pool?.kind ?? orchestrator.pool.default
  /** The run is in band by choice (not an `inline` pool a caller asked for): its console is captured. */
  let inBandChosen = host?.inBand ?? false
  const execArgv = options.pool?.execArgv
  const { bail } = options
  if (bail !== undefined && !(Number.isSafeInteger(bail.count) && bail.count >= 1)) {
    throw new OrchestratorError(
      'ORCH_BAD_OPTION',
      `bail.count (the failed tests that end the run) must be a whole number of at least 1 (got ${String(bail.count)})`,
    )
  }
  const bailAfter = orchestrator.bail.checkAfter
  if (options.shard !== undefined) checkShard(options.shard)
  if (options.shard !== undefined && options.timings?.update === true) {
    throw new OrchestratorError(
      'ORCH_BAD_OPTION',
      '--update-timings can’t be used together with --shard: shards that run one after another in one checkout would read the timings the last one wrote, cut the files differently, and run some twice and some never. Refresh the timings file on an unsharded run',
    )
  }

  const { detectLeaks } = options
  if (detectLeaks !== undefined && projects.some((p) => p.isolation === 'none' && detectLeaks(p))) {
    throw new OrchestratorError(
      'ORCH_BAD_OPTION',
      'detectLeaks can’t be used with isolation `none`: its files share one module registry and one environment for the worker’s life, so nothing is released after a file to check. Use isolation `registry` or `process`',
    )
  }

  // Coverage is the projects' own (their worker config says which files count); the run keeps
  // what the workers send. Its modules (and `@provino/coverage/node` behind them) load only when a
  // project collects (T1.10, T7.12): a run without coverage imports none of them.
  const coverageStore = projects.some((project) => project.config.coverage !== undefined)
    ? (await import('./coverage-store.ts')).createRawCoverageStore({
        // A run that only hands its takes on (a blob's shard) keeps none of them.
        retain: options.coverage?.rawOnly !== true,
        ...(host === undefined ? {} : { known: host.coverageMaps }),
      })
    : undefined
  /** The store the run finishes its coverage from: none for a run that only hands its takes on. */
  const finishing = options.coverage?.rawOnly === true ? undefined : coverageStore
  /** Keeps a worker's `coverage` event, and hands the take to `onTake`. */
  const keepCoverage = (
    workerId: number,
    event: Extract<WorkerEvent, { readonly type: 'coverage' }>,
  ): void => {
    if (coverageStore === undefined) return
    // Kept first: with no `onTake` the optional call would skip its argument.
    const take = coverageStore.add(workerId, event)
    options.coverage?.onTake?.(take)
  }

  const caches = host?.caches ?? new Map<string, ResultsCache>()
  const cacheFor = (project: ResolvedProject): ResultsCache | undefined => {
    if (options.cache === false) return undefined
    if (options.cache !== undefined) return options.cache
    const directory = cacheDirectories(project).results
    let cache = caches.get(directory)
    if (cache === undefined) {
      cache = createResultsCache(directory)
      caches.set(directory, cache)
    }
    return cache
  }
  // One seed for the run (`jest.getSeed()`): a project that gives none takes this one, so every
  // worker of every such project reports the same value, as Jest's single `globalConfig.seed`.
  const runSeed = host?.seed ?? Math.floor(0x1_0000_0000 * Math.random()) - 0x8000_0000
  /** Each lockfile's hash by path, so projects that share a lockfile read it once. */
  const lockfileHashes = host?.lockfileHashes ?? new Map<string, string>()
  // Two projects can share a name, yet differ in discovery, environment, transform or setup files;
  // each still needs a worker key, a file-id namespace and a results history of its own.
  const takenIdentities = new Set<string>()
  const nameCounts = Map.groupBy(projects, (project) => project.name)
  const cacheKeyCounts = Map.groupBy(projects, projectCacheKey)
  /** Each package directory's `version`, read once per run for the learned externals (D127). */
  const packageVersions = new Map<string, string>()
  const members: Member[] = projects.map((resolved, index) => {
    // The transform cache (T3.6) is on unless the run has no cache (`--no-cache`): the directory is
    // wiped here if the lockfile changed, and handed to the project's workers.
    const cached =
      options.cache === false
        ? resolved
        : withTransformCache(resolved, cacheDirectories(resolved).transform, lockfileHashes)
    const cache = cacheFor(cached)
    const seeded: SeededProject = {
      ...cached,
      config: { ...cached.config, seed: cached.config.seed ?? runSeed },
    }
    // The identity is taken before the learned externals go into the config, so it, and a shared
    // key's history, is the same in the run that learned them and the next one, which reads them.
    const base =
      nameCounts.get(seeded.name)?.length === 1
        ? seeded.name
        : `${seeded.name}#${configHash(seeded.config).slice(0, 8)}`
    const identity = takenIdentities.has(base) ? `${base}@${index}` : base
    takenIdentities.add(identity)
    const cacheKey = projectCacheKey(seeded)
    // The results history keeps its stable key, so editing a config doesn't lose it, unless
    // another project of the run has the same one.
    const cacheProject = cacheKeyCounts.get(cacheKey)?.length === 1 ? cacheKey : identity
    const project: SeededProject = {
      ...seeded,
      config: {
        ...seeded.config,
        loader: withLearnedExternals(seeded, cache, cacheProject, packageVersions),
      },
    }
    return {
      project,
      cacheProject,
      identity,
      projectIndex: index,
      // Asked of the project the caller gave: `project` above is a copy of it.
      detectLeaks: options.detectLeaks?.(resolved) === true,
      // What every file does with its snapshots (build-plan §6: the worker writes the `.snap` files).
      snapshots: snapshotMember(
        resolveUpdateMode({
          update: options.update ?? false,
          ci: project.config.ci,
          env: options.env ?? process.env,
          policy: project.policy.snapshot,
        }),
        project.policy.snapshot,
      ),
      cache,
      keyInput: {
        project: identity,
        pool: kind,
        environment: project.environment,
        environmentOptions: project.config.environment.options,
        execArgv: execArgv ?? process.execArgv,
        // What every worker gets on top of the coordinator's environment, and whose runtime it
        // boots (an opaque name, compared for equality only): projects that differ never share one.
        ...(options.pool?.workerEnv === undefined ? {} : { env: options.pool.workerEnv }),
        ...(project.dialect === null ? {} : { dialect: project.dialect.name }),
        ...(collectsV8(project) ? { ownWorkers: true } : {}),
      },
      keys: new Map(),
      provided: {},
    }
  })
  const byIdentity = new Map(members.map((member) => [member.identity, member]))
  const snapshotMembers = members.map((member) => member.snapshots)
  const inlineWrites = createInlineSnapshotWrites()

  const startedAt = performance.now()
  const stderr = options.stderr ?? process.stderr
  const unhandled: SerializedError[] = []
  /** The run's transform services, once started; a session's, or this run's own. */
  let services: TransformServices | undefined = host?.transformServices.current
  /** Whether this run made `services` and ends them. */
  let ownServices = false
  const transformClientFor: TransformClientFor = (config) => services?.clientFor(config)
  /** Global setup, once it has run (T9.15): its teardown comes after the run, whatever ends it. */
  let globalSetup: GlobalSetupRun | undefined
  /** The run ended in an error, so a failing teardown must not replace it. */
  let thrown = false
  /** Per worker, the file it ran last and when that file's `file:end` has been emitted. */
  const lastFile = new Map<number, { readonly info: FileInfo; readonly ended: Promise<void> }>()
  /** Per worker, the module paths its `deps` events have named: the ids are the worker's for its life. */
  const depsTables = host?.depsTables ?? new Map<number, DepsTable>()
  // Nothing starts until a file is run, but this is where a bad option throws (`recycle`, the
  // transport's own entry), so it comes before `run:start`. A run that then goes in band makes the
  // pool again, as an inline one: the first has started nothing. A watch session's run binds the
  // session's pool instead.
  function makePool(poolKind: PoolKind): Pool {
    const deps = poolDeps(poolKind)
    if (host !== undefined) return host.attach(deps)
    const { factory, poolOptions, exitWritesData } = poolSettings(options, poolKind, () => services)
    poolWorkers = poolOptions.maxWorkers
    return createPool(poolOptions, { ...deps, transport: () => factory, exitWritesData })
  }

  /**
   * Starts the run's transform services (D305): one for each distinct transform setup among the
   * projects with a file to run, before global setup and before any worker. A session's services,
   * once made, are kept: the run only gives them its files to walk.
   */
  async function startServices(entries: readonly QueuedFile[]): Promise<void> {
    const serviceMembers = members.map((member) => ({
      name: member.identity,
      rootDir: member.project.rootDir,
      config: {
        loader: member.project.config.loader,
        setupFiles: member.project.config.setupFiles,
        setupFilesAfterEnv: member.project.config.setupFilesAfterEnv,
        coverage: member.project.config.coverage,
      },
      files: entries.filter((entry) => entry.member === member).map((entry) => entry.file.path),
    }))
    const wanted = serviceMembers.some(
      (member) =>
        (member.config.loader.transform?.rules.length ?? 0) > 0 && member.files.length > 0,
    )
    if (!wanted) return
    const { serviceSpecsFor, startTransformServices } = await import(
      './transform-service/services.ts'
    )
    const specs = serviceSpecsFor(serviceMembers)
    if (specs.length === 0) return
    if (services !== undefined) {
      // A session's later run: a setup with no service yet (it had no file before) or whose
      // dependencies or configuration changed gets one, and the workers made before, which hold
      // channels to the services of their time only, are retired so the next ones get the new set.
      if ((await services.ensure(specs)) > 0) await host?.stopWorkers()
      return
    }
    services = await startTransformServices(specs, {
      entry: import.meta.resolve('@provino/orchestrator/transform-service'),
      stderr,
      onWarning: (message) => stderr.write(`Provino: warning: ${message}\n`),
      ...(options.pool?.workerEnv === undefined ? {} : { env: options.pool.workerEnv }),
    })
    if (host === undefined) ownServices = true
    else host.transformServices.current = services
  }

  /** The project of this run with `identity`, if it has one. */
  function findMember(identity: string | undefined): Member | undefined {
    return identity === undefined ? undefined : byIdentity.get(identity)
  }

  /** The project of this run with `identity`. */
  function memberOf(identity: string | undefined): Member {
    const member = findMember(identity)
    if (member === undefined) {
      throw new Error(`no project of this run is called ${JSON.stringify(identity)}`)
    }
    return member
  }

  /** What a worker is sent for each project by identity, or why it can't be: checked once per run. */
  const workerProjects = new Map<string, WorkerProject | OrchestratorError>()

  /**
   * What a worker that serves several projects is sent for the project `identity` with its first
   * file of it (`PoolDeps.project`), checked once per run that the link can write it: one it can't
   * throws `ORCH_BAD_INIT`, which fails that file and never the worker.
   */
  function workerProjectOf(identity: string): WorkerProject {
    let found = workerProjects.get(identity)
    if (found === undefined) {
      const member = memberOf(identity)
      const project: WorkerProject = {
        identity,
        config: member.project.config,
        provided: member.provided,
      }
      try {
        structuredClone(project)
        found = project
      } catch (cause) {
        found = new OrchestratorError(
          'ORCH_BAD_INIT',
          `The project ${JSON.stringify(identity)} can't be sent to a worker: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        )
      }
      workerProjects.set(identity, found)
    }
    if (found instanceof OrchestratorError) throw found
    return found
  }

  /** What the pool asks of this run: a worker's init, the coordinator methods, the run's signals. */
  function poolDeps(poolKind: PoolKind): RunPoolDeps {
    return {
      init: (workerKey, workerId, identity) => {
        // A worker boots the project of the file it starts for: the one its key names below
        // `realm`, for its whole life; at `realm` it is sent each other project with its first file.
        const member = memberOf(identity ?? workerKey.project)
        return {
          key: workerKey,
          workerId,
          project: member.identity,
          isolation: workerKey.isolation,
          // A worker starts only once global setup has run, when the values were merged.
          provided: member.provided,
          config: member.project.config,
          // A worker started after others sent their V8 modules sends none of those again.
          ...(coverageStore === undefined || coverageStore.v8Modules.size === 0
            ? {}
            : { coverageModules: [...coverageStore.v8Modules] }),
          ...(poolKind === 'inline' && inBandChosen ? { captureConsole: true as const } : {}),
          // A file raised to `process` in a `realm` project still runs in a vm context of its own.
          ...(workerKey.isolation === 'process' && member.project.isolation === 'realm'
            ? { processFileTier: 'realm' as const }
            : {}),
        }
      },
      project: workerProjectOf,
      methods: {
        readTimings: (file) => {
          for (const member of members) {
            const duration = member.cache?.get(
              member.cacheProject,
              relativePosix(member.project.rootDir, resolve(member.project.rootDir, file)),
            )?.durationMs
            if (duration !== undefined) return duration
          }
          return undefined
        },
      },
      onIdleEvents: idleEvents(),
      onError: (error, errorKind) => {
        // Late output that couldn't be handed to the bus, or a worker that ended badly with no file
        // to blame: errors of the run, not of a file (a lost worker also fails the run).
        if (errorKind === 'worker-lost') unhandled.push(serializeError(error))
        void bus.emit('error', serializeError(error), 'coordinator')
      },
      onWarning: (message) => stderr.write(`Provino: warning: ${message}\n`),
      // D301: the worker count follows the run's predicted work (the pool sizes nothing for a
      // transport that shares the process). The start costs are the machine's, kept in one cache
      // per run: the first project's.
      sizing: {
        planned: (keyId) => plannedCounts.get(keyId),
        startCost: (keyId) => startCostCache?.startCost(keyId),
        // Recorded as it comes, before the run's cache write (a watch session's runs too).
        onStartCost: (sample, request) => {
          startCostCache?.recordStartCost(workerKeyId(request.key), sample)
        },
      },
      ...(signal === undefined ? {} : { signal }),
      ...(options.forceSignal === undefined ? {} : { forceSignal: options.forceSignal }),
    }
  }
  /** The worker cap of the pool this run made (`RunInfo.workers`); a watch session's pool is its own. */
  let poolWorkers: number | undefined
  /**
   * The worker count the run's history plans per worker key id (D301), once the files are known;
   * a key with none ramps, as every key does until then and in a watch session.
   */
  let plannedCounts: ReadonlyMap<string, number> = new Map()
  /** Where the run's start costs are read and recorded: the first project's results cache. */
  const startCostCache = members[0]?.cache
  let pool = makePool(kind)

  /** What a worker sends while it stops reaches the bus under its last file, after that file's `file:end`. */
  function idleEvents(): (workerId: number, events: readonly WorkerEvent[]) => Promise<void> {
    const dispatch = createIdleDispatch({
      bus,
      fileOf: (workerId) => lastFile.get(workerId)?.info,
      onUnhandled: (error) => void unhandled.push(error),
      ...(coverageStore === undefined ? {} : { onCoverage: keepCoverage }),
    })
    return async (workerId, events) => {
      // A worker is retired once its last file is done, and its stop-time events must still follow
      // that file's `file:end`. Today they always do (they arrive over IPC, a macrotask, and
      // `runFile` emits `file:end` within microtasks of `pool.run` settling), so this wait is a
      // guard for an `await` added there later, not something a test can reach now.
      await lastFile.get(workerId)?.ended
      await dispatch(workerId, events)
    }
  }

  /** Per project, the modules its test files loaded (`affected.graph: 'recorded-then-static'`). */
  let recorded: ReadonlyMap<Member, RecordedGraph> = new Map()
  /** A run whose files run only some of their tests (`-t`) or none (`--collectTests`). */
  const partialRun =
    options.collectOnly === true ||
    (options.testNamePattern !== undefined && options.testNamePattern !== '')
  /** Where a project keeps its affected-test caches: none under `--no-cache`. */
  const affectedCacheDir = (member: Member): string | null =>
    options.cache === false ? null : cacheDirectories(member.project).results

  /** The result of each queued file that has one. */
  const results = new Map<QueuedFile, FileResult>()
  /** The time of each file that ran to its end, by the path the timings file knows it by (`--update-timings`). */
  const measured = new Map<string, number>()
  let queue: readonly QueuedFile[] = []
  let interrupted = false
  let announced = false
  /** The run ends by throwing before its reporters are told it ended (Jest dispatches no `onRunComplete`). */
  let endUnreported = false
  /** `--bail`: the failed tests counted so far, and whether the count has ended the run. */
  let failedTests = 0
  let bailed = false
  /** What an aborted `signal` means: the signal its reason names (`RUN_SIGNALS`), else an interruption. */
  const cutShort = (): RunEndReason => {
    const named: unknown = signal?.reason
    return isRunSignal(named) ? RUN_SIGNALS[named].reason : RUN_SIGNALS.SIGINT.reason
  }
  /** Adds failed tests to the run's count, and ends the run if that reaches `bail.count`. */
  function countFailed(count: number): void {
    failedTests += count
    checkBail()
  }
  /**
   * Reached `bail.count`: no more files start. Under Jest's rule (checked after each file) the
   * running files are killed, as Jest's own exit does; under the rule checked after each test they
   * are cancelled (T5.12): each stops its running test, skips the rest as `cancelled` and is
   * reported with what it ran.
   */
  function checkBail(): void {
    if (bail === undefined || bailed || failedTests < bail.count) return
    bailed = true
    pool.cancelQueued()
    if (bailAfter === 'file') void pool.close()
    else pool.cancelRunning('bail')
  }
  let handles: OpenHandleTracker | undefined
  /** Each queued file's run, once every file has been asked for. */
  let running: readonly Promise<void>[] = []

  /** The files that have a result, in queue order. */
  const finishedFiles = (): FileResult[] => queue.flatMap((entry) => results.get(entry) ?? [])

  const summarize = (
    reason: RunSummary['reason'],
    openHandles: readonly OpenHandle[] = [],
    coverage?: CoverageSummary,
  ): RunSummary => {
    const run = mergedSnapshots(snapshotMembers)
    return {
      reason,
      files: finishedFiles(),
      unhandled,
      durationMs: performance.now() - startedAt,
      ...(run === undefined
        ? {}
        : { snapshots: run, snapshotsFail: snapshotsFailRun(snapshotMembers) }),
      ...(openHandles.length === 0 ? {} : { openHandles }),
      ...(coverage === undefined ? {} : { coverage }),
    }
  }

  /** The lines each file runs at under `file:line` filters, set once the files are discovered. */
  let locations: ReadonlyMap<string, readonly number[]> = new Map()

  /** One file, from its turn in the queue to its `file:end`. */
  async function runFile(entry: QueuedFile): Promise<void> {
    const { member } = entry
    /** This file's failed tests: added to the run's count as they fail, or when the file ends. */
    let failedInFile = 0
    /** The worker that took the file (set by `onStart`, before any of its events). */
    let takenBy = -1
    const dispatch = createFileDispatch({
      bus,
      file: entry.info,
      onUnhandled: (error) => void unhandled.push(error),
      ...(coverageStore === undefined
        ? {}
        : { onCoverage: (event) => keepCoverage(takenBy, event) }),
      onTestFailed: () => {
        failedInFile++
        if (bailAfter === 'test') countFailed(1)
      },
      depsTable: () => {
        let table = depsTables.get(takenBy)
        if (table === undefined) {
          table = createDepsTable()
          depsTables.set(takenBy, table)
        }
        return table
      },
    })
    /**
     * The file ran whole and passed, plain, and the run was not cut short: its time is its whole
     * time, so it can be a warm time or pair with one (D301). Not under `-t`, a bail or a signal,
     * nor with a test skipped (a `.only` or a skip shortens the file), nor under coverage (an
     * instrumented time, which shares its worker key with plain ones).
     */
    const wholePass = (): boolean =>
      dispatch.result?.state === 'pass' &&
      dispatch.skipped === 0 &&
      !dispatch.failedAfterEnd &&
      !dispatch.runnerFailed &&
      !partialRun &&
      !bailed &&
      signal?.aborted !== true &&
      member.project.config.coverage === undefined
    const lines = locations.get(entry.file.path) ?? []
    const job: FileJob = {
      file: entry.file.path,
      fileId: entry.info.fileId,
      project: member.identity,
      updateSnapshots: member.snapshots.update,
      ...(options.collectOnly === true ? { collectOnly: true as const } : {}),
      ...(lines.length === 0 ? {} : { lines }),
      ...(member.detectLeaks ? { detectLeaks: true as const } : {}),
      ...(options.logHeapUsage === true ? { logHeapUsage: true as const } : {}),
      ...(options.testNamePattern === undefined
        ? {}
        : { testNamePattern: options.testNamePattern }),
    }
    let takenAt: number | undefined
    /** When a worker took the file, on the wall clock: what its recorded graph is stamped with. */
    let takenAtWall: number | undefined
    const ended = Promise.withResolvers<void>()
    try {
      const polled = await pool.run({
        key: entry.key,
        job,
        ...(entry.predictedMs === undefined ? {} : { expectedMs: entry.predictedMs }),
        // What its time as a worker's first file pairs with; `measuredMs` is none unless that
        // time is a whole one (`wholePass`), so a `-t` run pairs nothing.
        ...(entry.warmMs === undefined ? {} : { warmMs: entry.warmMs }),
        measuredMs: () => (wholePass() ? dispatch.result?.durationMs : undefined),
        onStart: async (workerId) => {
          takenBy = workerId
          takenAt = performance.now()
          takenAtWall = Date.now()
          lastFile.set(workerId, { info: entry.info, ended: ended.promise })
          await bus.emit('file:start', entry.info, workerId)
        },
        onEvents: dispatch.handle,
        ...(host === undefined ? {} : { staleModules: host.staleModules }),
        // Jest's rule counts a file's failed tests when the file ends: before its worker takes
        // another file, or `--bail` would start one it is about to give up.
        // A file the worker found leaking is failed whole and its tests are discarded (Jest's
        // `onFailure`, which adds no failed test and never checks `bail`), so they count for none.
        onDone: (done) => {
          if (bailAfter === 'file') countFailed(done.leaks === true ? 0 : failedInFile)
        },
      })
      // The file's inline snapshots go into the source before it is reported (D113).
      const outcome = await withInlineSnapshots(
        polled,
        inlineWrites,
        {
          rootDir: member.project.rootDir,
          policy: member.project.policy.snapshot,
          update: member.snapshots.update,
        },
        (text) => void stderr.write(`${text}\n`),
      )
      if (outcome.type === 'aborted') {
        // The run's own bail cut this file short: Jest reports no result for a file it kills, so
        // neither do we (the one exception to `file:start` having a `file:end`). A signal that
        // came too is the stronger reason.
        if (bailed && signal?.aborted !== true) return
        interrupted = true
        // A watch run's interrupt (a key during it: the session's signal) and the policy's `drop`:
        // the killed file reports no result, as Jest's watcher ignores one once it is interrupted
        // (it keeps its `file:start`: a reporter drops it at the next `run:start`, see CLAUDE.md).
        if (host !== undefined && orchestrator.watch.interruptedFiles === 'drop') return
        // A file that never started was never announced as started: nothing to end.
        if (takenAt === undefined) return
      }
      if (outcome.type === 'start-failed') {
        // No worker took the file, but a `file:end` always has a `file:start` before it: this one
        // names the worker whose failed start the file's error is.
        await bus.emit('file:start', entry.info, outcome.workerId)
      }
      if (outcome.type === 'done' && dispatch.result === undefined) {
        // The runner's errors became this file's result, so they are not also unhandled errors of
        // the run (`resultOf`): the default reporter would print them twice, and `fail-run` count them twice.
        for (const error of dispatch.runnerErrors) {
          const at = unhandled.lastIndexOf(error)
          if (at !== -1) unhandled.splice(at, 1)
        }
      }
      if (outcome.type === 'done' && outcome.done.snapshot !== undefined) {
        entry.member.snapshots.aggregate.add(outcome.done.snapshot, entry.file.path)
      }
      const elapsedMs = takenAt === undefined ? 0 : performance.now() - takenAt
      const reported = resultOf(entry.info, outcome, dispatch.result, elapsedMs, {
        ended: dispatch.todo,
        collected: dispatch.tests,
        runnerFailed: dispatch.runnerFailed,
        runnerErrors: dispatch.runnerErrors,
        failedAfterEnd: dispatch.failedAfterEnd,
        todoOnlyFile: member.project.policy.orchestrator.todoOnlyFile,
        failsWithNoTests: failsWithNoTests(
          member.project.policy.orchestrator,
          options.passWithNoTests,
        ),
      })
      // The worker finished the file and the inline snapshot write failed it.
      const result: FileResult =
        outcome.type === 'done' && outcome.done.leaks === true
          ? leakedResult(reported)
          : outcome !== polled
            ? { ...reported, resultsDiscarded: true }
            : reported
      // A start failure or an interruption says nothing about the file; a skipped file isn't
      // remembered (as Jest's).
      if (
        outcome.type !== 'start-failed' &&
        outcome.type !== 'aborted' &&
        result.state !== 'skip'
      ) {
        member.cache?.record(
          member.cacheProject,
          entry.info.path,
          // The time orders the next run either way; a partial one plans no workers, and only a
          // file that was not its worker's first and ran whole, on a worker of its own process
          // (an inline time is no worker's warm time), is a warm time (D301).
          nextHistory(member.cache.get(member.cacheProject, entry.info.path), {
            durationMs: result.durationMs,
            failed: result.state === 'fail',
            tests: dispatch.tests,
            at: Date.now(),
            partial: partialRun,
            wholeWarm:
              kind !== 'inline' &&
              outcome.type === 'done' &&
              outcome.first !== true &&
              result.state === 'pass' &&
              wholePass(),
          }),
        )
      }
      // What the worker learned to evaluate per file (D127), for the next run's workers.
      if (
        outcome.type === 'done' &&
        outcome.done.reevaluated !== undefined &&
        member.cache !== undefined
      ) {
        learnExternals(
          member.cache,
          member.cacheProject,
          member.project.rootDir,
          outcome.done.reevaluated,
          packageVersions,
        )
      }
      // A record is the file's whole closure only when every test ran: a test `-t`, `.only` or
      // `.skip` left out may load what the others don't, and an older, whole record is kept. It is
      // stamped with the time the file was taken, so a save while it ran makes it stale.
      if (
        outcome.type === 'done' &&
        dispatch.deps !== undefined &&
        result.state !== 'skip' &&
        !partialRun &&
        dispatch.skipped === 0 &&
        takenAtWall !== undefined
      ) {
        recorded.get(member)?.record(entry.file.path, dispatch.deps, takenAtWall)
      }
      results.set(entry, result)
      // A time is a measurement only when the file ran to its end: a crash, a kill and a failed
      // start say nothing about how long it takes.
      if (outcome.type === 'done') measured.set(entry.timingsPath, result.durationMs)
      await bus.emit('file:end', result)
    } finally {
      ended.resolve()
    }
  }

  /** Writes the history; it is a convenience, so a failure is a line on `stderr`, never a rejection. */
  async function writeCache(): Promise<void> {
    if (options.collectOnly === true) return
    try {
      const written = new Set(members.flatMap((member) => member.cache ?? []))
      await Promise.all([
        ...[...written].map((cache) => cache.write()),
        ...[...recorded.values()].map((graph) => graph.save()),
      ])
    } catch (error) {
      // A read-only directory must not fail a run that passed.
      stderr.write(`Provino: could not write the results cache: ${messageOf(error)}\n`)
    }
  }

  /**
   * `--update-timings`: this run's file times into the timings file. Like the results cache it is a
   * convenience a failing disk must not turn into a failed run, so a failure is a line on `stderr`.
   * The file is read again here, so a run that wrote in the meantime keeps its entries.
   */
  async function writeTimingsFile(
    file: string,
    seen: ReadonlySet<string> | undefined,
  ): Promise<void> {
    try {
      let existing: TimingsFile | undefined
      try {
        existing = await readTimings(file)
      } catch (error) {
        // A file this run replaces: say so, and write the new one.
        stderr.write(`Provino: replacing the timings file: ${messageOf(error)}\n`)
      }
      await writeTimings(file, mergeTimings(existing, measured, seen))
    } catch (error) {
      stderr.write(`Provino: could not write the timings file: ${messageOf(error)}\n`)
    }
  }

  /**
   * Eviction by size is the coordinator's, after the run (Track 3 R5). It runs once the reporters
   * have the summary, so nothing waits on it, and it skips a directory no worker wrote to.
   */
  function pruneTransformCaches(): void {
    const directories = new Set(
      members.flatMap((member) => member.project.config.loader.cacheDir ?? []),
    )
    for (const directory of directories) pruneTransformCache(directory)
  }

  try {
    const cwd = resolve(options.cwd ?? process.cwd())
    const runRoot = options.root ?? first.rootDir
    const { shard } = options
    const timingsFile = resolve(cwd, options.timings?.file ?? join(runRoot, TIMINGS_FILE_NAME))
    // A shard cuts by the timings file, so a file that is there and wrong stops the run: shards that
    // read it differently would drop test files between them.
    const timings = shard === undefined ? undefined : await readTimings(timingsFile)
    // What each test file loaded, for the projects whose policy selects by it (the neutral one).
    const recordedGraphs = new Map<Member, RecordedGraph>()
    for (const member of members) {
      const cacheDir = affectedCacheDir(member)
      if (
        cacheDir !== null &&
        member.project.policy.orchestrator.affected.graph === 'recorded-then-static'
      ) {
        recordedGraphs.set(
          member,
          await (host?.openRecordedGraph ?? openRecordedGraph)(
            affectedCachePaths(cacheDir, member.cacheProject).deps,
          ),
        )
      }
    }
    recorded = recordedGraphs
    const everyFile = await Promise.all(
      members.map(async (member) => {
        const everything = await discoverProject(member.project)
        // A selection takes the place of the file filters (Jest ignores path patterns in related mode).
        const selected =
          options.selection === undefined
            ? selectFiles(everything, options.fileFilters ?? [], {
                rootDir: member.project.rootDir,
                cwd,
              })
            : host !== undefined
              ? await host.selectAffected(
                  member,
                  everything,
                  options.selection,
                  recordedGraphs.get(member),
                )
              : await selectAffected(
                  member,
                  everything,
                  options.selection,
                  affectedCacheDir(member),
                  recordedGraphs.get(member),
                )
        // The project's own filter (`--filter`) takes either, as Jest filters the tests it found.
        const own = projects[member.projectIndex]
        const discovered =
          options.fileFilter === undefined || own === undefined
            ? selected
            : await options.fileFilter(own, selected)
        return { member, everything, discovered }
      }),
    )
    if (options.uniqueFiles === true && everyFile.length > 1) await assertNoSharedFiles(everyFile)
    // A location (`file:line`) needs the file's full name: one that names no file the run found is
    // refused before anything starts, as Vitest's `globTestSpecifications` does.
    if (options.fileFilters?.some((filter) => filter.kind === 'pathLine') === true) {
      locations = resolveLocations(
        everyFile.flatMap(({ discovered }) => discovered.map((file) => file.path)),
        options.fileFilters,
        cwd,
      )
    }
    // Jest shards the one list of every project's files, after the file filters.
    const shards =
      shard === undefined
        ? undefined
        : shardFiles(
            everyFile.map(({ member, discovered }) => ({
              rootDir: member.project.rootDir,
              files: discovered,
            })),
            { shard, fallback: orchestrator.shard.fallback, runRoot, timings },
          )
    // Every config value is checked before any setup runs, a project with no file to run included,
    // as Vitest checks each one when it builds the project: one that can't cross to a worker is a
    // startup error.
    const inherited = configProvided(options.globalSetup?.provide)
    for (const member of members) member.provided = configProvided(member.project.provide)
    // `onlyFailures` comes after the shard and the sort in Jest; as a filter it commutes with the sort.
    const found = everyFile.map((entry, index) => {
      const sharded = shards?.[index] ?? entry.discovered
      return {
        ...entry,
        discovered:
          options.onlyFailures === undefined
            ? sharded
            : keepFailed(entry.member, sharded, options.onlyFailures),
      }
    })
    for (const [member, graph] of recordedGraphs) {
      const everything = everyFile.find((entry) => entry.member === member)?.everything ?? []
      graph.prune(
        new Set(everything.map((file) => join(member.project.rootDir, file.relativePath))),
      )
    }
    // Whether the files run in this process, now that the run's files are known (Jest's
    // `shouldRunInBand`, from the policy's numbers): the pool is made again as an inline one.
    const inBand = shouldRunInBand({
      // A caller that names `forks` or `threads` has chosen, unless it says the kind is only for a
      // run that is not in band: only `runInBand` and `detectOpenHandles` move it into this process.
      policy:
        (options.pool?.automaticInBand ?? options.pool?.kind === undefined)
          ? orchestrator.inBand
          : NO_AUTOMATIC_IN_BAND,
      ...(options.runInBand === true ? { runInBand: true } : {}),
      ...(options.detectOpenHandles === true ? { detectOpenHandles: true } : {}),
      ...(host === undefined ? {} : { watch: true }),
      workerMemoryLimit: options.pool?.recycle?.memoryLimitBytes !== undefined,
      maxWorkers: options.pool?.maxWorkers ?? defaultMaxWorkers(),
      fileCount: found.reduce((sum, entry) => sum + entry.discovered.length, 0),
      timingsMs: found.flatMap(({ member, discovered }) =>
        discovered.flatMap((file) => {
          const time = member.cache?.get(member.cacheProject, file.relativePath)?.durationMs
          return time === undefined || time === 0 ? [] : [time]
        }),
      ),
    })
    // A session's pool is its own for every run: its kind was decided when it was made.
    if (inBand && kind !== 'inline' && host === undefined) {
      await pool.close()
      kind = 'inline'
      inBandChosen = true
      pool = makePool(kind)
      for (const member of members) {
        member.keyInput = { ...member.keyInput, pool: kind }
        member.keys.clear()
      }
    } else if (inBand) {
      inBandChosen = options.runInBand === true || options.detectOpenHandles === true
    }
    // Each file's worker key: its project's at the tier its docblock or history asks for (T2.11).
    const warn = (warning: string): void => {
      stderr.write(`Provino: warning: ${warning}\n`)
    }
    const keyed = await Promise.all(
      found.map(({ member, discovered }) => keysOf(member, discovered, warn)),
    )
    const keys = keyed.map((entry) => entry.keys)
    const raisedNote = mockRaiseNote(keyed.map((entry) => entry.raised))
    if (raisedNote !== null) warn(raisedNote)
    const info: RunInfo = {
      root: runRoot,
      projects: projects.map((project) => project.name),
      startTime: startedAt,
      watch: host !== undefined,
      ...(shard === undefined
        ? {}
        : { shard: { index: shard.index, count: shard.count, listHash: listHashOf(everyFile) } }),
      inBand: kind === 'inline',
      ...(poolWorkers === undefined ? {} : { workers: poolWorkers }),
    }
    if (found.every((entry) => entry.discovered.length === 0)) {
      announced = true
      await bus.emit('run:start', info, [])
      await pool.close()
      const cut = signal?.aborted === true
      // Jest still schedules an empty run when `--passWithNoTests` lets it go on, so its
      // CoverageReporter writes the reports of an empty map and checks the thresholds over it
      // (runJest.ts L338-L352, `coverage/threshold-no-tests`): a group that names a path or a glob
      // finds no data, and the run fails. Without the flag Jest ends before it schedules anything
      // (`threshold-no-tests-no-flag`). No project had a file, so none is added as untested.
      const coverage =
        finishing === undefined || cut || options.coverage?.reportEmptyRun !== true
          ? undefined
          : await (await import('./coverage.ts')).finishCoverage(
              finishing,
              [],
              options.coverage,
              members[0]?.project,
            )
      const summary = summarize(
        cut ? cutShort() : (coverage?.thresholdFailures.length ?? 0) > 0 ? 'failed' : 'passed',
        [],
        coverage,
      )
      await bus.emit('run:end', summary)
      return summary
    }

    // Project by project in the config's order, but the `realm` projects' files, which share their
    // workers, in one order per worker key (`planQueue`).
    // D301: a pool that doesn't share this process orders each key's files by their time without
    // a worker's cold start (the cold start it has learned, or `null` while it has none); an inline
    // pool and a custom `fileOrder` keep today's order and plan (nothing is moved first to learn).
    const coldStartOf =
      kind === 'inline' || options.fileOrder !== undefined
        ? undefined
        : (keyId: string): number | null => startCostCache?.startCost(keyId)?.coldMs ?? null
    const planned = planQueue(found, runRoot, keys, timings, options.fileOrder, coldStartOf)
    queue = qualifyDuplicatePaths(planned.queue)
    // D301: with history, the pool starts only the workers the predicted work needs (the in-band
    // choice above came first, and is the policy's alone). A session's pool is its own and ramps;
    // a pool of one worker has nothing to plan. A key still learning its cold start plans one more.
    if (poolWorkers !== undefined && poolWorkers > 1) {
      plannedCounts = plannedPerKey(
        queue.map((entry) => ({ keyId: workerKeyId(entry.key), predictedMs: entry.predictedMs })),
        (keyId) => keyStartCostMs(startCostCache?.startCost(keyId)),
        poolWorkers,
        planned.learning,
      )
    }

    // Jest's order: the files are known, the setup runs, then the reporters hear the run start. A
    // project with no file to run has no setup (Jest's `allTests` only holds projects with tests).
    // A run that was interrupted before this point sets nothing up: the pool never starts a file,
    // and the run ends with the signal's reason, as it would one moment later.
    if (signal?.aborted !== true && options.collectOnly !== true) {
      // When the queue is one sequencer's order over every project, the hooks follow it as it is.
      const hookOrder = planned.oneOrder
        ? projectsInQueueOrder(queue)
        : sequencedProjects(found, options.globalSetup)
      globalSetup = await runGlobalSetup(hookOrder, {
        hooks: options.globalSetup,
        signal,
        forceSignal: options.forceSignal,
        transformClientFor,
      })
      // Each distinct transform setup gets one service, after global setup (what it sets in
      // `process.env` is what the service's transformers and the workers' keys read) and ahead of
      // every worker, that loads the transformers once and prefetches in the queue's order.
      await startServices(planned.queue)
    }
    for (const member of members) {
      member.provided = providedFor(
        member.project,
        { inherited, own: member.provided },
        globalSetup,
      )
    }
    // Only the projects that run files had their setups run: the others' values say nothing.
    host?.onProvided(
      new Map(
        found
          .filter((entry) => entry.discovered.length > 0)
          .map(({ member }) => [member.identity, member.provided]),
      ),
    )

    announced = true
    await bus.emit(
      'run:start',
      info,
      queue.map((entry) => entry.info),
    )
    for (const entry of queue) await bus.emit('file:queued', entry.info)

    // `runFile` asks the pool for its worker before its first `await`, so every file is requested
    // by the time `drain` runs: from here on an idle worker has nothing to wait for.
    if (options.detectOpenHandles === true) {
      handles = collectOpenHandles({ roots: members.map((m) => m.project.rootDir) })
    }
    // A V8 take is the worker's whole life: a session starts this run's workers fresh and ends them
    // with it (the take comes as each one stops, before the coverage is finished below).
    const takesAtStop =
      host !== undefined &&
      coverageStore !== undefined &&
      members.some((member) => collectsV8(member.project))
    if (takesAtStop) await host.stopWorkers()
    // A project on the native engine starts every run with new workers, as jest-light-runner
    // destroys its pool after each `runTests`: Node's module cache keeps every module a warm
    // worker loaded, its state and its memory, and nothing can drop one.
    const nativeProjects = new Set(
      members
        .filter((member) => member.project.policy.module.engine === 'native')
        .map((member) => member.identity),
    )
    if (host !== undefined && !takesAtStop && nativeProjects.size > 0) {
      await host.retireProjects(nativeProjects)
    }
    running = queue.map((entry) => runFile(entry))
    pool.drain()
    await Promise.all(running)
    // The history is complete; writing it overlaps the workers' shutdown. The pool is closed only
    // after a session's stop: closing detaches the run, and a V8 take that came after would be lost.
    const writing = writeCache()
    if (takesAtStop) await host.stopWorkers()
    await Promise.all([pool.close(), writing])
    // Each project's snapshot files that no test file has, as Jest's scheduler finds them once
    // every file ran (DV96); a collect-only pass or an interrupted run looks for none. Only a
    // project with a selected file is cleaned: `scheduleTests` builds its contexts from the tests
    // it is given (TestScheduler L124-L127, L204-L224), so a path filter or a shard that leaves a
    // project no file leaves its orphan snapshot files alone, under `-u` too.
    if (options.collectOnly !== true && !interrupted && signal?.aborted !== true) {
      // Every resolver is built before any project is cleaned, and one that fails ends the run
      // with its error, as `updateSnapshotState` does.
      const cleanups = await Promise.all(
        found.flatMap(({ member, discovered }) =>
          discovered.length === 0
            ? []
            : [
                prepareObsoleteSnapshotCleanup(
                  member.project,
                  member.snapshots.update,
                  transformClientFor,
                ).then(
                  (clean) => ({ member, clean }),
                  (error: unknown) => {
                    // `scheduleTests` throws here, before it dispatches `onRunComplete`: the files'
                    // results are out, the reporters hear no totals, and the error is the run's.
                    endUnreported = true
                    throw error
                  },
                ),
              ],
        ),
      )
      for (const { member, clean } of cleanups) member.snapshots.removed.push(...clean())
    }
    // A `-t` run executes only the matching tests of each file, so its durations are not the files'.
    const partial = options.testNamePattern !== undefined && options.testNamePattern !== ''
    if (options.timings?.update === true && options.collectOnly === true) {
      // Nothing ran: a collect-only pass's durations are not the files' and would skew the shards.
    } else if (options.timings?.update === true && partial) {
      stderr.write(
        'Provino: not updating the timings file: -t runs only some of each file’s tests, so the times are not the files’ times\n',
      )
    } else if (options.timings?.update === true) {
      // Dropping the entries of files that are gone is only right for a run that saw every file.
      const sawAll = shard === undefined && (options.fileFilters ?? []).length === 0
      await writeTimingsFile(
        timingsFile,
        sawAll
          ? new Set(
              found.flatMap(({ member, everything }) =>
                everything.map((file) =>
                  relativePosix(runRoot, join(member.project.rootDir, file.relativePath)),
                ),
              ),
            )
          : undefined,
      )
    }
    // After the last worker has stopped: what it could not clean up is what is left.
    const openHandles = (await handles?.collect()) ?? []
    handles = undefined

    const failed =
      bailed ||
      finishedFiles().some((file) => file.state === 'fail') ||
      snapshotsFailRun(snapshotMembers) ||
      (orchestrator.unhandledErrors === 'fail-run' && unhandled.length > 0)
    // A signal that came while the run was winding down (the pool closing, the cache being written,
    // the open handles being collected) leaves no file in the middle of anything, but it is still
    // the user's interruption: the summary says so, and the exit code is the signal's.
    const cut = interrupted || signal?.aborted === true
    // Jest's CoverageReporter reports at the end of a run that was not interrupted, over the
    // projects that had a file to run (`_addUntestedFiles`' test contexts).
    const coverage =
      finishing === undefined || cut
        ? undefined
        : await (await import('./coverage.ts')).finishCoverage(
            finishing,
            found
              .filter((entry) => entry.discovered.length > 0)
              .map((entry) => entry.member.project),
            options.coverage,
            undefined,
            transformClientFor,
          )
    const summary = summarize(
      cut
        ? cutShort()
        : failed || (coverage?.thresholdFailures.length ?? 0) > 0
          ? 'failed'
          : 'passed',
      openHandles,
      coverage,
    )
    await bus.emit('run:end', summary)
    pruneTransformCaches()
    return summary
  } catch (error) {
    thrown = true
    await pool.close()
    // A session's pool doesn't wait for the files it killed: each still ends (its `file:end`)
    // before the reporters hear the run ended, and none reaches the session's next run.
    if (host !== undefined) await Promise.allSettled(running)
    // The hook that tracks resources is process-wide: it must not outlive the run.
    handles?.dispose()
    // Reporters that heard `run:start` hear how it ended, whatever threw.
    if (announced && !endUnreported) {
      try {
        await bus.emit('error', serializeError(error), 'coordinator')
        await bus.emit('run:end', summarize('failed'))
      } catch (reportFailure) {
        stderr.write(
          `Provino: could not report the failure to the reporters: ${messageOf(reportFailure)}\n`,
        )
      }
    }
    throw error
  } finally {
    // After the reporters have the summary (or the run failed), in the policy's order. A teardown
    // that throws fails a run that didn't; after a failure it is only a line on `stderr`.
    try {
      await globalSetup?.teardown()
    } catch (error) {
      // biome-ignore lint/correctness/noUnsafeFinally: the point: a teardown that fails replaces the summary of a run that ended well, and after a failed run it must not replace that run's own error
      if (!thrown) throw error
      stderr.write(`Provino: global teardown failed: ${messageOf(error)}\n`)
    } finally {
      // The services come down last: a global teardown's loader may still ask them.
      if (services !== undefined && options.onTransformServices !== undefined) {
        options.onTransformServices(await services.report().catch(() => []))
      }
      if (ownServices) await services?.close()
    }
  }
}

/** The sequencer a project's policy asks for; `fileOrder`, when given, is its `sort`. */
function sequencerFor(project: ResolvedProject, fileOrder?: Sequencer['sort']): Sequencer {
  const sequencer = createHistorySequencer({
    unknownFirst: project.policy.orchestrator.sequence.unknownFirst,
    shardFallback: project.policy.orchestrator.shard.fallback,
  })
  if (fileOrder === undefined) return sequencer
  return {
    shard: sequencer.shard,
    sort(files) {
      const ordered = fileOrder(files)
      const wanted = new Set(files.map((file) => file.path))
      if (
        ordered.length !== files.length ||
        new Set(ordered.map((file) => file.path)).size !== files.length ||
        ordered.some((file) => !wanted.has(file.path))
      ) {
        throw new OrchestratorError(
          'ORCH_BAD_OPTION',
          'fileOrder must return every file it was given, each once',
        )
      }
      return ordered
    },
  }
}

/**
 * What the sequencer reads of a discovered file: its path, its size and its history. `key` names
 * the project the file belongs to, which the order breaks ties by.
 */
function scheduleInputOf(
  file: DiscoveredFile,
  key: string,
  history: FileHistory | undefined,
): ScheduleInput {
  return {
    path: file.relativePath,
    project: key,
    sizeBytes: file.sizeBytes,
    ...(history === undefined ? {} : { history }),
  }
}

/** Whether `hooks` names a setup or a teardown module. */
function hasHooks(hooks: RunGlobalHooks | undefined): boolean {
  return hooks !== undefined && (hooks.setup.length > 0 || hooks.teardown.length > 0)
}

/**
 * The projects that have a file to run, in the order Jest's one sorted list of every project's
 * files reaches them (`allTests` after `sequencer.sort`, which `runGlobalHook` reads): the run's
 * global setup follows it, and so does which project's config a hook several share gets. When the
 * queue is that one order already (`planQueue`'s `oneOrder`), the hooks read it from the queue
 * (`projectsInQueueOrder`) and this is not asked; otherwise the queue goes project by project, or a
 * block per worker key, so the order is worked out here, only when there are hooks and more than
 * one project to put in order.
 */
function sequencedProjects(
  found: readonly { readonly member: Member; readonly discovered: readonly DiscoveredFile[] }[],
  runHooks: RunGlobalHooks | undefined,
): SeededProject[] {
  const withFiles = found.filter((entry) => entry.discovered.length > 0)
  const [first] = withFiles
  if (first === undefined) return []
  if (
    withFiles.length < 2 ||
    !(hasHooks(runHooks) || withFiles.some(({ member }) => hasHooks(member.project.globalSetup)))
  ) {
    return withFiles.map(({ member }) => member.project)
  }
  const inputs: ScheduleInput[] = withFiles.flatMap(({ member, discovered }) =>
    scheduleInputsOf(member, discovered),
  )
  const sorted = sequencerFor(first.member.project).sort(inputs)
  const byIdentity = new Map(withFiles.map(({ member }) => [member.identity, member.project]))
  return [...new Set(sorted.map((input) => input.project))].flatMap(
    (identity) => byIdentity.get(identity) ?? [],
  )
}

/**
 * The projects of `queue`, each once, in the order their first file comes: the order of the run's
 * global setup when the queue is one sequencer's order over every project.
 */
function projectsInQueueOrder(queue: readonly QueuedFile[]): SeededProject[] {
  const seen = new Set<Member>()
  const projects: SeededProject[] = []
  for (const { member } of queue) {
    if (seen.has(member)) continue
    seen.add(member)
    projects.push(member.project)
  }
  return projects
}

/**
 * Whether `project` collects V8 coverage: a process has one profiler, and its take is the worker's
 * whole life, so such a project keeps workers of its own at the `realm` tier
 * (`WorkerKeyInput.ownWorkers`), and a watch session starts its workers fresh for each run.
 */
function collectsV8(project: SeededProject): boolean {
  return project.config.coverage?.provider === 'v8'
}

/** The worker key of `member`'s files at `tier`: made once per tier (`workerKeyOf`). */
function keyFor(member: Member, tier: IsolationTier): WorkerKey {
  let key = member.keys.get(tier)
  if (key === undefined) {
    key = workerKeyOf({ ...member.keyInput, isolation: tier })
    member.keys.set(tier, key)
  }
  return key
}

/**
 * Each file's worker key, by its path: the project's isolation tier, raised by what the file's
 * docblock asks for (`@provino-isolate`) or an earlier run learned (the results cache's `tier`),
 * never lowered (`tierFor`, T2.11). A pragma that names no tier is a warning, and the file keeps its
 * tier. A project that already runs every file as `process` reads no docblock.
 *
 * Under `none` (D223) a file that calls a module mock (`scanNoneTierFile`: the hoister's prefilter,
 * then its parse, over the project's hoist policy) starts from `registry`, and so does every file of
 * a project whose setup files call one (read once per run): the mock would miss a module an earlier
 * file of the worker loaded, and the modules loaded against it would stay for later files. Only a
 * `none` project reads whole files; the worker's module-mock registry refuses a mock the scan could
 * not see. `raised` counts the files the scan took to `registry`, for the run's one note.
 */
async function keysOf(
  member: Member,
  discovered: readonly DiscoveredFile[],
  warn: (warning: string) => void,
): Promise<{ readonly keys: Map<string, WorkerKey>; readonly raised: MockRaise }> {
  const { isolation, config } = member.project
  const keys = new Map<string, WorkerKey>()
  const hoist = config.loader.hoist
  const setupMocks =
    isolation === 'none' &&
    (
      await Promise.all(
        [...config.setupFiles, ...config.setupFilesAfterEnv].map((path) =>
          scanNoneTierFile(path, hoist),
        ),
      )
    ).some((scan) => scan.moduleMocks)
  const choices = await mapInBatches(discovered, BATCH, async (file) => {
    const scan = isolation === 'none' ? await scanNoneTierFile(file.path, hoist) : undefined
    const docblock =
      scan !== undefined
        ? scan.docblock
        : isolation === 'process'
          ? undefined
          : await readIsolatePragma(file.path)
    const mocks = setupMocks || scan?.moduleMocks === true
    const configured = mocks ? 'registry' : isolation
    const learned = member.cache?.get(member.cacheProject, file.relativePath)?.tier
    const choice = tierFor(file.relativePath, {
      configured,
      ...(docblock === undefined ? {} : { docblock }),
      ...(learned === undefined ? {} : { learned }),
    })
    return { choice, raised: mocks && choice.source === 'config' }
  })
  let files = 0
  for (const [index, file] of discovered.entries()) {
    const found = choices[index]
    if (found === undefined) continue
    for (const warning of found.choice.warnings) warn(warning)
    if (found.raised) files++
    keys.set(file.relativePath, keyFor(member, found.choice.tier))
  }
  return { keys, raised: { files, bySetup: setupMocks && files > 0 } }
}

/** The files `keysOf` raised from `none` to `registry` for their module mocks. */
interface MockRaise {
  readonly files: number
  /** A project's setup files call a module mock, so all its files were raised. */
  readonly bySetup: boolean
}

/** The run's one line about the files raised for their module mocks, or `null` when none was. */
function mockRaiseNote(raises: readonly MockRaise[]): string | null {
  const files = raises.reduce((sum, raise) => sum + raise.files, 0)
  if (files === 0) return null
  const counted = files === 1 ? '1 test file' : `${files} test files`
  const why = raises.some((raise) => raise.bySetup)
    ? `their project's setup files declare module mocks, so ${counted}`
    : `${counted} ${files === 1 ? 'declares' : 'declare'} module mocks and`
  return `${why} ran at isolation 'registry' instead of 'none': under 'none' every file of a worker shares one module graph, which a module mock can't be right for.`
}

/** Files queued in one sequencer's order: whose sequencer, their inputs, each one's entry by `entryKey`. */
interface QueueBlock {
  readonly project: ResolvedProject
  readonly inputs: ScheduleInput[]
  readonly entries: Map<string, QueuedFile>
}

/**
 * What names a queued file in its block: its project and its path. A `fileOrder` may hand back
 * copies of the inputs, so they are matched by value, never by identity.
 */
function entryKey(input: ScheduleInput): string {
  return `${input.project}\0${input.path}`
}

/** What the sequencer reads of each of `member`'s `discovered` files, its history from the results cache. */
function scheduleInputsOf(member: Member, discovered: readonly DiscoveredFile[]): ScheduleInput[] {
  return discovered.map((file) =>
    scheduleInputOf(
      file,
      member.identity,
      member.cache?.get(member.cacheProject, file.relativePath),
    ),
  )
}

/**
 * Adds `member`'s files to `block`, each with what the sequencer reads of it. The cache's history of
 * files the project no longer has is pruned first: `everything` is the project's whole file set
 * (discovery is unfiltered), so the history of any other file is stale; `discovered` is what a run's
 * file filters kept, and is what runs. Pruning against the filtered set would drop the history of
 * every file the filter left out.
 */
function addQueueEntries(
  block: QueueBlock,
  member: Member,
  everything: readonly DiscoveredFile[],
  discovered: readonly DiscoveredFile[],
  runRoot: string,
  keys: ReadonlyMap<string, WorkerKey>,
  timings: TimingsFile | undefined,
  coldStartOf: ((keyId: string) => number | null) | undefined,
  learning: Set<string>,
): void {
  const { project, cache, cacheProject } = member
  cache?.prune(cacheProject, new Set(everything.map((file) => file.relativePath)))
  const inputs = scheduleInputsOf(member, discovered)
  for (const [at, file] of discovered.entries()) {
    const scheduled = inputs[at]
    if (scheduled === undefined) continue
    const key = keys.get(file.relativePath) ?? keyFor(member, project.isolation)
    const keyId = workerKeyId(key)
    // The order's hint (D301): what a worker's cold start adds to a file of this key, when known.
    const input: ScheduleInput =
      coldStartOf === undefined ? scheduled : { ...scheduled, coldStartMs: coldStartOf(keyId) }
    if (pairsColdStart(input)) learning.add(keyId)
    const runPath = relativePosix(runRoot, join(project.rootDir, file.relativePath))
    // How long the file is expected to take, for a reporter's time left: its last run's time from
    // the results cache the sequencer reads, else its time in the timings file (read only for a
    // shard), else none.
    const expectedMs = input.history?.durationMs ?? timings?.files[runPath]
    // What the pool plans and grows by: its warm time, else a time that is the file's whole time
    // (not from a partial run, not of a failed file), else the timings file's (D301).
    const { history } = input
    const predictedMs = predictedTime(history, timings?.files[runPath])
    const warmMs = history?.warmMs
    block.inputs.push(input)
    block.entries.set(entryKey(input), {
      member,
      file,
      key,
      timingsPath: runPath,
      ...(predictedMs === undefined ? {} : { predictedMs }),
      ...(warmMs === undefined ? {} : { warmMs }),
      info: {
        fileId: fileIdOf(member.identity, file.relativePath),
        path: file.relativePath,
        project: project.name,
        projectIndex: member.projectIndex,
        ...(runPath === file.relativePath ? {} : { runPath }),
        ...(expectedMs === undefined ? {} : { expectedMs }),
      },
    })
  }
}

/** `block`'s files in the order its project's sequencer (or `fileOrder`) puts them in. */
function inOrder(block: QueueBlock, fileOrder?: Sequencer['sort']): QueuedFile[] {
  const ordered: QueuedFile[] = []
  for (const input of sequencerFor(block.project, fileOrder).sort(block.inputs)) {
    const entry = block.entries.get(entryKey(input))
    if (entry !== undefined) ordered.push(entry)
  }
  return ordered
}

/**
 * Every project's files in the order they run, and whether that is one sequencer's order over every
 * project with files (`oneOrder`: every one at the `realm` tier, on one worker key, with no
 * `fileOrder`). The files of the projects at the `realm` tier, which share their workers (D300),
 * are queued together: one block per worker key they run on, in the order the keys first appear,
 * each in the order its first project's sequencer gives over all of its files, as Jest's sequencer
 * orders every project's files together; the blocks sit at the first such project. Projects that
 * share a key keep one order, and a project with a key of its own (V8 coverage, another dialect)
 * is ordered on its own, so the files never alternate between keys. Every other project's files are
 * queued project by project in the config's order, each by its own sequencer, so a worker changes
 * project only at a boundary. A `fileOrder` is per project, so with one the `realm` projects are
 * queued project by project too.
 */
function planQueue(
  found: readonly {
    readonly member: Member
    readonly everything: readonly DiscoveredFile[]
    readonly discovered: readonly DiscoveredFile[]
  }[],
  runRoot: string,
  keys: readonly (ReadonlyMap<string, WorkerKey> | undefined)[],
  timings: TimingsFile | undefined,
  fileOrder: RunProjectOptions['fileOrder'],
  coldStartOf: ((keyId: string) => number | null) | undefined,
): {
  readonly queue: QueuedFile[]
  readonly oneOrder: boolean
  readonly learning: ReadonlySet<string>
} {
  const learning = new Set<string>()
  // Each project's own block, or the one place of the shared blocks, in the config's order.
  const placed: (QueueBlock | 'shared')[] = []
  const shared = new Map<string, QueueBlock>()
  let ownBlocks = 0
  for (const [index, { member, everything, discovered }] of found.entries()) {
    const sharing = fileOrder === undefined && member.project.isolation === 'realm'
    let block: QueueBlock | undefined
    if (discovered.length > 0) {
      if (sharing) {
        const id = workerKeyId(keyFor(member, member.project.isolation))
        block = shared.get(id)
        if (block === undefined) {
          block = { project: member.project, inputs: [], entries: new Map() }
          if (shared.size === 0) placed.push('shared')
          shared.set(id, block)
        }
      } else {
        block = { project: member.project, inputs: [], entries: new Map() }
        placed.push(block)
        ownBlocks++
      }
    }
    // A project with no file to run still has its history pruned.
    addQueueEntries(
      block ?? { project: member.project, inputs: [], entries: new Map() },
      member,
      everything,
      discovered,
      runRoot,
      keys[index] ?? new Map(),
      timings,
      coldStartOf,
      learning,
    )
  }
  const ordered = placed.map((place) =>
    place === 'shared'
      ? [...shared.values()].flatMap((block) => inOrder(block))
      : inOrder(place, fileOrder),
  )
  return { queue: ordered.flat(), oneOrder: ownBlocks === 0 && shared.size === 1, learning }
}

/**
 * A file the worker found leaking, failed whole: its tests are discarded (`resultsDiscarded`) and
 * its one error is Provino's own text, which a dialect with a wording of its own replaces where it
 * reads `FileResult.leaks` (the Jest dialect's result builder does).
 */
function leakedResult(reported: FileResult): FileResult {
  return {
    ...reported,
    state: 'fail',
    resultsDiscarded: true,
    leaks: true,
    errors: [
      {
        name: 'Error',
        message:
          'The file leaks memory: its environment was still reachable after its teardown (detectLeaks)',
      },
    ],
  }
}

/**
 * How a file's pool outcome becomes its result; `end` is the result the file's `file-end` carried
 * (`FileDispatch.result`, as the worker sent it), if any.
 */
function resultOf(
  file: FileInfo,
  outcome: PoolOutcome,
  end: TaskResult | undefined,
  elapsedMs: number,
  rules: FileRules,
): FileResult {
  const failed = (
    durationMs: number,
    errors: SerializedError[],
    workerExit?: WorkerExit,
  ): FileResult => ({
    file,
    state: 'fail',
    durationMs,
    ...(workerExit === undefined ? {} : { workerExit }),
    errors,
  })
  switch (outcome.type) {
    case 'aborted':
      // Only a file that had started gets here: the run ended while it was running.
      return failed(elapsedMs, [
        {
          name: 'Interrupted',
          message: `The run was interrupted while ${file.path} was running`,
        },
      ])
    case 'crashed':
      return failed(elapsedMs, [crashError(file, outcome.exit)], outcome.exit)
    case 'failed':
      return failed(elapsedMs, [serializeError(outcome.error)])
    case 'start-failed':
      return failed(0, [serializeError(outcome.error)], outcome.exit)
    case 'done': {
      if (end === undefined) {
        // The runner threw before the file could end (its `start` failed: an environment that
        // can't load, a loader hook missing in the worker): that error is the file's, as Jest's
        // `onFailure` reports a suite that failed to run.
        if (rules.runnerErrors.length > 0) return failed(elapsedMs, [...rules.runnerErrors])
        return failed(elapsedMs, [
          {
            name: 'Error',
            message: `The worker finished ${file.path} without reporting its result`,
          },
        ])
      }
      // A file the worker's runner failed after it ran (its environment's teardown threw) is
      // failed whole, as Jest's `runTest` rejecting is: the error is the file's, whatever it
      // declared and however its tests ended.
      // A file that passed and had an error charged to it after its `file-end` fails too.
      const state =
        rules.runnerFailed || (rules.failedAfterEnd && end.state === 'pass')
          ? 'fail'
          : stateOf(end.state, rules)
      // A file that ended with no error and collected no test declared none, which Jest fails
      // ("Your test suite must contain at least one test."): collected is what counts, so a file
      // whose tests are all skipped or todo is not this.
      const noTests =
        state !== 'fail' &&
        rules.failsWithNoTests &&
        rules.collected === 0 &&
        end.errors.length === 0
      return {
        file,
        state: noTests ? 'fail' : state,
        durationMs: end.durationMs,
        errors: noTests ? [NO_TESTS_ERROR] : end.errors,
        ...(outcome.done.snapshot === undefined ? {} : { snapshot: outcome.done.snapshot }),
        ...(end.childOrder === undefined ? {} : { childOrder: end.childOrder }),
        ...(outcome.done.heapUsedBytes === undefined
          ? {}
          : { heapUsedBytes: outcome.done.heapUsedBytes }),
      }
    }
    default:
      return outcome satisfies never
  }
}
