import type { ChangedFilesProvider, DependencyExtractorFactory } from '../affected.ts'
import type { JsonValue } from '../clone-safe.ts'
import type { ProcessObject, WindowIntrinsics } from '../environment.ts'
import type { IsolationTier } from '../isolation.ts'
import type { Behaviour } from './behaviour.ts'

/**
 * Worker pool kinds: child processes, worker threads, or in the coordinator's own
 * process (`inline`, Jest's `--runInBand`).
 * @public
 */
export type PoolKind = 'forks' | 'threads' | 'inline'

/**
 * The environment a test file asks for, as the coordinator sees it.
 * @public
 */
export interface EnvironmentRequest {
  /** The environment's name. */
  readonly name: string
  /** The project's options for the environment (Jest's `testEnvironmentOptions`, wrapped by the adapter). */
  readonly options?: { readonly [key: string]: JsonValue }
  /** Export conditions the resolver uses for the environment. */
  readonly conditions?: readonly string[]
}

/**
 * Returns the resolver export conditions for an environment.
 * @public
 */
export type EnvironmentConditions = (env: EnvironmentRequest) => readonly string[]

/**
 * The two configs a global setup or teardown function is called with under the
 * `global-and-project-config` signature, as the dialect's config reader built them (Jest's
 * `GlobalConfig` and `ProjectConfig`). They are coordinator-local: a hook runs in the coordinator
 * and these never cross to a worker, so they are not JSON and may hold what the hook should see (a
 * class instance, a function).
 * @public
 */
export interface GlobalSetupArgs {
  /** The run's global config as the dialect's reader built it. */
  readonly globalConfig: object
  /** The project's config as the dialect's reader built it. */
  readonly projectConfig: object
}

/**
 * What a global hook that throws, or is no function, is reported as: the `Error` this returns,
 * whatever the hook threw. `hook` is the one that failed and `path` its module. A reporter prints
 * the error's `name` and `message` as the header and the `    at ` lines of its `stack` as the
 * frames. The function may return the thrown error itself, rewritten.
 * @public
 */
export type GlobalSetupFailure = (
  thrown: unknown,
  context: { readonly hook: 'globalSetup' | 'globalTeardown'; readonly path: string },
) => Error

/**
 * The `orchestrator` slice, read by `@provino/orchestrator`: discovery, scheduling,
 * bail, watch, exit codes, and each file's isolation tier and environment.
 * @public
 */
export interface OrchestratorPolicy {
  // research: track-01 L224, track-11 L524
  /** Default test globs. Jest: `__tests__` plus `.test`/`.spec`. Vitest: `.test`/`.spec` only. */
  readonly include: readonly string[]
  // research: track-01 L224
  /** Default excluded globs. */
  readonly exclude: readonly string[]
  // research: track-09 L557
  /**
   * When the failed-test count is checked against `--bail`.
   * Jest: `file`. Vitest: `test`.
   */
  readonly bail: { readonly checkAfter: 'file' | 'test' }
  // research: track-01 L226, track-09 L561
  /** When watch mode is on without a flag. Jest: `never`. Vitest: `tty-not-ci`. */
  readonly watchDefault: 'never' | 'tty-not-ci'
  /** Watch mode settings. */
  readonly watch: {
    // research: track-09 L560
    /** What the first watch run covers. Jest: `changed` (`all` with `--watchAll`). Vitest: `all`. */
    readonly initialRun: 'changed' | 'all'
    // T11.16 records the Vitest value.
    /**
     * What a watch run that was interrupted (a key during it) reports of the files it killed:
     * `report` (each fails `Interrupted`) or `drop` (none: no result, as a bailed file has none).
     * Neutral: `report`. Jest: `drop` (`TestScheduler.ts` lines 138-141 and 184-187 ignore a result once
     * the watcher is interrupted; recorded by `watch/key-during-run`). Vitest: not recorded yet.
     */
    readonly interruptedFiles: 'report' | 'drop'
  }
  // research: track-09
  /**
   * Where the files a change touched come from (`-o`, `--changedSince`, `--lastCommit`,
   * `--changedFilesWithAncestor`, watch's own selection): a provider the coordinator loads, so the
   * commands it runs (git, hg, sl) are the dialect's. Jest: `jestChangedFiles`
   * (`@provino/dialect-jest/internal/affected`; jest-changed-files rebuilt). Neutral and Vitest: `null`, so a
   * selection by changed files is refused with `ORCH_NOT_IMPLEMENTED`.
   */
  readonly changedFiles: Behaviour<ChangedFilesProvider> | null
  /** Which files a change reaches: how the dependency graph is read. */
  readonly affected: {
    /**
     * What reads a file's import specifiers: a `Behaviour` the coordinator loads, or `null` for the
     * lexer of `@provino/loader/graph`. Jest: `jestDependencyExtractor` (haste's regex extractor;
     * which edges count is observable). Neutral and Vitest: `null`.
     */
    readonly extractor: Behaviour<DependencyExtractorFactory> | null
    /**
     * How a mock reaches the files that use it: `dir` is the mock directory's name, `adjacent`
     * counts `<dir>/<basename>` beside a resolved file as an edge to it, and `byName` counts the
     * root mock found by name for a specifier that doesn't resolve. Jest: `__mocks__`, both on.
     * Neutral: `__mocks__`, adjacent only. `null`: no mock edges.
     */
    readonly mockEdges: {
      readonly dir: string
      readonly adjacent: boolean
      readonly byName: boolean
    } | null
    /**
     * What a change to the project's own inputs (its config file, setup files, global setup and
     * teardown, environment module, root `package.json`, lockfiles and tsconfig) selects.
     * `project-inputs`: every file of the project. `none`: only what the graph reaches (Jest's).
     */
    readonly invalidateAll: 'project-inputs' | 'none'
    /**
     * Where the graph comes from. `static`: the specifiers in the sources. `recorded-then-static`:
     * a test file whose recorded `deps` are newer than every dependency uses the record, else the
     * sources. Jest: `static`. Neutral: `recorded-then-static`.
     */
    readonly graph: 'static' | 'recorded-then-static'
    /**
     * Which export conditions an edge resolves with. `environment`: the project's own (what its
     * workers load the file with). `none`: no environment's; a `require` lookup's defaults
     * (`require`, `node`, `default`), as jest-resolve-dependencies resolves with no `conditions`.
     * Jest: `none`. Neutral: `environment`.
     */
    readonly conditions: 'environment' | 'none'
  }
  /**
   * What an `include` glob (Jest's `testMatch`) is matched against. Jest: `absolute-path`, so a
   * relative glob needs a leading `**\/` or `<rootDir>`. Vitest: `root-relative-path`. Ours.
   * Evidence: `policy/orchestrator-match-path`.
   */
  readonly globMatchesOn: 'absolute-path' | 'root-relative-path'
  /**
   * What a file whose tests are only skipped and todo ones, with at least one todo, ends as: Jest
   * marks a suite skipped only when every test is pending, so a todo test makes it `pass`; Vitest's
   * rule is not recorded yet. Neutral: `skip`, since nothing ran. Evidence: `cli/report-todo-only`
   *.
   */
  readonly todoOnlyFile: 'pass' | 'skip'
  // T11.16 records the Vitest value.
  /**
   * What a file that declares no test at all (nothing collected, no error: a helper under
   * `__tests__`, a file of one empty `describe`) ends as. `fail`: the file fails with "no tests",
   * whatever `passWithNoTests` says. `fail-unless-pass-with-no-tests`: it fails, unless the run
   * passes with no tests (`--passWithNoTests`, or the policy's `passWithNoTests`), when it passes.
   * `pass`: it passes, as nothing failed. A file whose tests are all skipped or todo, or that `-t`
   * left no test of, collected some, so it is none of these. Jest: `fail`, whose scheduler turns a
   * result with no test results into "Your test suite must contain at least one test." (a runtime
   * error, a failed suite, exit 1), also under `--passWithNoTests`, which is about finding no
   * files. Neutral: `fail-unless-pass-with-no-tests`, the rule Vitest 5.0.5's `runFiles` applies
   * to a file with no task (`runner/run.ts`). Vitest: the same value, read from that source and
   * not yet recorded (its `describe` with no test fails the suite as well, which this
   * file-level key does not see). Evidence for Jest: `cli/empty-test-file`,
   * `cli/empty-test-file-pass-with-no-tests`, and the files that stay passing,
   * `cli/empty-test-file-skipped-and-todo` and `cli/empty-test-file-name-pattern`.
   */
  readonly noTestsFile: 'fail' | 'fail-unless-pass-with-no-tests' | 'pass'
  /**
   * Whether the worker records where each `console` call was made (`ConsoleEvent.origin`: the
   * call site as one `at …` line, the way Jest's `BufferedConsole` keeps one). Jest: `stack`.
   * Neutral and Vitest: `none` (their text has no such line). Evidence:
   * `cli/report-default` (the `at Object.log (console.test.ts:4:11)` lines).
   */
  readonly consoleOrigin: 'stack' | 'none'
  /**
   * What becomes of a test file's `console` calls and its writes to `process.stdout` and
   * `process.stderr` in a worker: `capture` (each is a console event, which the reporters print
   * with its file) or `pass-through` (nothing is installed: they reach the worker's own streams,
   * which the coordinator forwards, and no reporter hears of them). Neutral, Jest and Vitest:
   * `capture`. A Jest config that names jest-light-runner: `pass-through` (that runner installs no
   * capture and reports `console: null`). Evidence: `cli/report-default`,
   * `cli/light-runner-console`.
   */
  readonly console: 'capture' | 'pass-through'
  // research: track-01 L227
  /** Whether a run that finds no tests passes. Jest: `false`. Vitest: `false`. */
  readonly passWithNoTests: boolean
  // research: track-01 L228, track-09 L563. `usage` is the code for a command line or config the runner refuses before any test is found (U3, B14c); the neutral value is 2, Track 9's `ExitCode.UsageError`, and both dialects record 1 (`cli/unknown-flag`, `cli/bad-config`).
  /**
   * Exit codes. Jest: 1/1/1, and 1 for `usage`. Vitest: 1/1/1,
   * and 1 for `usage`.
   */
  readonly exitCodes: {
    readonly failure: number
    readonly noTests: number
    readonly unhandled: number
    readonly usage: number
  }
  // research: track-01 L229
  /** What an unhandled error does to the run. Jest: `fail-run`. Vitest: `fail-run`. */
  readonly unhandledErrors: 'fail-run' | 'ignore'
  // research: track-01 L230, track-08 L516
  /** Default coverage provider. Jest: `istanbul`. Vitest: `v8`. */
  readonly coverageProvider: 'v8' | 'istanbul'
  // research: track-01 L230, track-08 L519
  /**
   * Default coverage reporters.
   * Jest: json, text, lcov, clover. Vitest: text, html, clover, json.
   */
  readonly coverageReporters: readonly string[]
  // research: track-01 L231
  /** A test slower than this is reported as slow, in ms. Jest: 5000. Vitest: 300. */
  readonly slowTestThresholdMs: number
  // research: track-01 L232, track-02 L455 DECISIONS D6, D207, D283.
  /**
   * Isolation tier when config sets none: a default, plus overrides per environment name. It is a
   * scalar, widened to carry a per-environment default as data.
   * Jest: `realm`, with Provino's own `jsdom` and `happy-dom` at `registry`. Vitest: `registry`.
   * The neutral `byEnvironment` is empty.
   */
  readonly isolationDefault: {
    readonly default: IsolationTier
    readonly byEnvironment: Readonly<Record<string, IsolationTier>>
  }
  // research: track-01 L232
  /** Default test environment. Jest: `node`. Vitest: `node`. */
  readonly envDefault: string
  /**
   * The `process` a test file sees, which its environment installs. `per-file`: a copy of the
   * worker's `process` made for the file, as jest-util's `createProcessObject` makes one: the same
   * members and prototype, but listeners of its own (none when the file starts, and the worker
   * never emits on it, so an `exit` or `uncaughtException` listener a file adds is never called
   * and never reaches the next file), a copy of `env` (a change stays in the file, and a child
   * process started without an `env` option doesn't see it), a `send` that does nothing, and
   * `getBuiltinModule('process')` the copy. `shared`: the worker's own `process`, so listeners
   * and `env` changes outlive the file. Jest: `per-file` (recorded: `env/process-per-file-listeners`,
   * `env/process-per-file-env`, `env/process-setup-listener-per-file`, `env/process-uncaught-listener`,
   * `env/process-identity`). Vitest: `shared` (its node environment builds no global; it isolates
   * files by process instead). Neutral: `per-file`.
   */
  readonly processObject: ProcessObject
  /**
   * Whose `Object.prototype` and `Error.prototype` a DOM window's classes end in, where the test
   * runs in the worker's realm and the window is a vm context of its own. `worker`: after the window
   * is put on the global, the environment re-links the roots jsdom links to the window's own
   * built-ins (`EventTarget.prototype` and `DOMException.prototype`; every other jsdom class is
   * built in the worker's realm) to the worker's, so `document.createElement('div') instanceof
   * Object` and `new DOMException() instanceof Error` hold in a test, as in Jest, where the test
   * runs inside the window. Limits, all in code jsdom runs inside the window (a `<script>`,
   * `window.eval`), where Jest says the opposite: `Object.prototype` patches made there don't reach
   * the window or its nodes, the window and nodes get the worker's `hasOwnProperty`, `toString` and
   * `isPrototypeOf`, and `window instanceof Object` and `node instanceof Object` are false. Also
   * not re-linked: jsdom's iterator objects (`NodeList#entries()` and similar), which are still no
   * `instanceof Object` in a test, where Jest gives true. `window`: nothing is re-linked. Jest: `worker` (recorded:
   * `env/realm-instanceof`, `env/realm-domexception`). `worker` also gates two more links a jsdom
   * window gets from the Jest adapter: the window's implementation symbol (a UI event's `view`) and
   * its own `constructor` and `Symbol.toStringTag` (so the global reads as `Window`). Vitest: `window` (its jsdom environment
   * populates the worker's global as Provino's does and re-links nothing; not recorded yet).
   * Neutral: `worker`.
   */
  readonly windowIntrinsics: WindowIntrinsics
  // D44.
  /**
   * What happens to the one-shot work a file queued on the worker's own timers (a `setImmediate`, a
   * `setTimeout`) when the file's window closes: a file-scoped environment whose global has a
   * `document`. `drain-then-cancel`: while the window is still there the worker runs the file's
   * pending immediates and shortest timeouts, for a bounded number of event-loop turns, so a shared
   * package's queued flush (React's scheduler) runs with the window and clears its "flush posted"
   * flag; then it clears the file's immediates and timeouts still pending, so none fires into the
   * next file. Intervals and message ports are left alone (a shared package may keep them for every
   * file). The bound, what counts as the file's work and the limits are in `wiki/native.md` ("Work
   * left queued when a jsdom file ends") and `@provino/orchestrator`'s `file-work.ts`. `outlives-file`:
   * nothing is done, and such work runs whenever it is due. Under isolation `none` the environment
   * outlives its files and nothing is done either. Ours (#227): neutral `drain-then-cancel`; Jest
   * `outlives-file` (a Jest project's window is its own `jest-environment-jsdom`, whose timers
   * the dialect cancels itself); Vitest `outlives-file` (its value before the key).
   */
  readonly windowFileWork: 'drain-then-cancel' | 'outlives-file'
  // D281 (B31 I88).
  /**
   * What the worker does with Node's pending `setImmediate` callbacks as a file ends (a library
   * that takes the function from `node:timers` queues work there that no wrapper on the global timers
   * sees). `drain`: before the environment is torn down and the file's globals are put back, the
   * worker yields whole event-loop turns while Node counts any ref'd immediate in the process, the
   * worker's own included (so nearly every file pays one quick turn), at most 50 turns whatever
   * the callbacks take, so the callbacks run (and the ones they queue) while the globals they read
   * are still there; what is still pending after the bound runs later, as it does under `leave`.
   * `leave`: nothing is done. Jest: `drain`
   * (a test context keeps its globals until it is dropped, so such a callback finds them); Vitest
   * and neutral: `leave`. Not applied under isolation `none`, where nothing is put back per file,
   * nor at the realm tier, where the file's context keeps its globals and a late immediate runs
   * after the environment's teardown.
   */
  readonly nodeImmediatesAtTeardown: 'drain' | 'leave'
  // T11.16 records the Vitest value.
  /**
   * The `Error.stackTraceLimit` a worker sets as it boots, before any file loads, and again as each
   * file starts, before the environment's setup, and puts back when it stops; `null` leaves the process's own. Jest: `100` (recorded:
   * `cli/stack-runner-frames`). Vitest: `null`, not recorded yet. Neutral: `null` (speed: V8
   * captures 10 frames for each error).
   */
  readonly stackTraceLimit: number | null
  /**
   * The environment variable that holds the worker's number (`WorkerInit.workerNumber`), set in the
   * worker's `process.env` before its first file loads, or `null` for none. Jest:
   * `'JEST_WORKER_ID'`. Vitest and neutral: `null`.
   */
  readonly workerIdVariable: string | null
  // research: track-08 L515
  /**
   * Docblock pragmas that pick a file's environment.
   * Jest: `['jest-environment']`. Vitest: `['vitest-environment', 'jest-environment']`.
   */
  readonly environmentPragmas: readonly string[]
  // research: track-08 L514
  /**
   * Resolver export conditions per environment. Jest: the environment's `exportConditions()`
   * (jsdom `['browser']`, node `['node', 'node-addons']`). Vitest: `['node']` for the built-ins.
   */
  readonly environmentConditions: Behaviour<EnvironmentConditions>
  // research: track-09 L555
  /** Default pool. Jest: `forks` (`threads` with `workerThreads`). Vitest: `forks`. */
  readonly pool: { readonly default: PoolKind }
  /**
   * Whether a small run goes in band (in the coordinator's own process, the `inline` pool) without
   * being asked, and when: `single` (one file, or at most one worker), and up to `fastFileCount`
   * files when some file has a time in the results cache and every cached time is under `slowMs`.
   * `single: false` and `fastFileCount: 0`: a run is in band only when asked (`runInBand`,
   * `detectOpenHandles`). Jest's `shouldRunInBand`: `{ single: true, fastFileCount: 20, slowMs: 1000 }`
   * (recorded: a single file runs inline, `policy/orchestrator-run-in-band`). Vitest and neutral:
   * `{ single: false, fastFileCount: 0, slowMs: 0 }`.
   */
  readonly inBand: {
    readonly single: boolean
    readonly fastFileCount: number
    readonly slowMs: number
  }
  // research: track-09 L558
  /**
   * How `--shard=i/n` splits the files when no file has a time in the timings file. `sha1-slice`:
   * the files sorted by the sha1 of their root-relative path, then contiguous slices by count
   * (Jest's). `rooted-sha1-slice`: the same over each path with a leading `/` (Vitest's
   * `BaseSequencer.shard` hashes the absolute path with the root cut off). `path-slice`: the files
   * sorted by path, then contiguous slices by count. With timings, every dialect cuts contiguous
   * slices of the path-sorted files by predicted time. Jest: `sha1-slice` (recorded:
   * `cli/shard-1-of-3` to `3-of-3`). Vitest: `rooted-sha1-slice` (recorded: `cli/vitest-shard-1-of-3`
   * to `3-of-3`). Neutral: `path-slice`.
   */
  readonly shard: { readonly fallback: ShardFallback }
  // research: track-09 L559
  /** Whether files with no timing history run first. Jest: `true`. Vitest: `true`. */
  readonly sequence: { readonly unknownFirst: boolean }
  // research: track-09 L564
  /**
   * The `globalSetup` module's signature: `(globalConfig, projectConfig)`
   * (`global-and-project-config`), or `(project)` returning a teardown (`project-with-teardown`).
   * The values name the behaviour, never a runner. Jest: `global-and-project-config`. Vitest: `project-with-teardown`.
   */
  readonly globalSetup: {
    readonly signature: 'global-and-project-config' | 'project-with-teardown'
    /**
     * The order the teardowns run in, against the setups': the same (`in-order`) or the opposite
     * (`reverse`). Jest: `in-order` (`runGlobalHook` walks one list for both; recorded by
     * `cli/global-setup-projects`). Vitest: `reverse`. Evidence for Vitest: its source
     * (`core.ts` closes the projects last to first).
     */
    readonly teardownOrder: 'in-order' | 'reverse'
    /**
     * A setup path several owners list (projects, and the run's own hooks): run `once`, by the
     * first owner that lists it, its provided values reaching every project that lists it; or
     * once for each owner (`per-project`), each run with its own owner's context and provided to
     * that owner alone. Jest: `once` (`runGlobalHook` makes a `Set` of the paths; recorded by
     * `cli/global-setup-sequence`). Vitest: `per-project` (each `TestProject` runs its own list,
     * `project.ts` `_initializeGlobalSetup`; recorded by `cli/vitest-global-setup-shared-path`).
     * Neutral: `once`.
     */
    readonly sharedPath: 'once' | 'per-project'
    // T11.16 records it.
    /**
     * What a hook that throws, or is no function, is reported as. Jest: the thrown `Error` with
     * its message rewritten in place to `Jest: Got error running {hook} - {path}, reason:
     * {message}` (its class and frames kept); for a value that is no `Error`, or whose message
     * can't be rewritten, a new `Error` with that text, the value printed by pretty-format three
     * levels deep (recorded by `cli/global-setup-throws`, `-typeerror`, `-object` and `-string`).
     * Neutral: an `Error` that names the hook and the path, with the thrown error as its `cause`.
     * Vitest: the neutral behaviour, until what its source raises is recorded.
     */
    readonly failure: Behaviour<GlobalSetupFailure>
  }
}

/**
 * How a shard splits the files when no timings say otherwise (`orchestrator.shard.fallback`).
 * @public
 */
export type ShardFallback = 'sha1-slice' | 'rooted-sha1-slice' | 'path-slice'
