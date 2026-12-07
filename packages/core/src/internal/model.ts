// The collector's mutable tree and the async-context store. Everything here is worker-only and
// never crosses threads; the clone-safe `TaskNode`s are built from it once collection ends.

import type {
  AnyFunction,
  DescribeRetry,
  FileHandle,
  FileTask,
  Frame,
  JsonValue,
  LazyFrame,
  LifecycleListener,
  LifecycleRef,
  RunMode,
  RuntimeHookKind,
  SkipReason,
  SourceLocation,
  SuiteHandle,
  SuiteTask,
  TaskId,
  TestContext,
  TestRunHandle,
  TestTask,
} from '@provino/types'
import type { Site } from '../collector/location.ts'
import type { RetrySpec } from '../collector/retry.ts'
import type { AttemptFixtures } from '../definitions/resolve.ts'
import type { DefinitionSet } from '../definitions/table.ts'
import type { InvokeEnv } from '../executor/invoke.ts'

/** A user function as stored: any function is assignable; it is called with `Reflect.apply`. */
export type UserFn = AnyFunction

/** The hooks a suite can declare. */
export type DeclaredHookKind =
  | 'beforeAll'
  | 'beforeEach'
  | 'afterEach'
  | 'afterAll'
  | 'aroundEach'
  | 'aroundAll'

/** The suite hooks: they take file and worker fixtures only (T5.9). */
export type SuiteHookKind = Extract<DeclaredHookKind, 'beforeAll' | 'afterAll' | 'aroundAll'>

/** Whether `kind` is a suite hook's. */
export function isSuiteHook(kind: DeclaredHookKind): kind is SuiteHookKind {
  return kind === 'beforeAll' || kind === 'afterAll' || kind === 'aroundAll'
}

/** Where a fixture or hook was registered: a bounded stack captured then (T5.9). */
export interface ErrorSiteSource {
  readonly message: string
  readonly stack?: string
}

/** Why a node is skipped, as registration, focus and the filters decide it. */
export type NodeSkipReason = Extract<
  SkipReason,
  'modifier' | 'only-filter' | 'name-filter' | 'condition'
>

/** One declared hook. `ordinal` is its index among the owner's hooks of the same kind. */
export interface HookNode {
  readonly kind: DeclaredHookKind
  readonly fn: UserFn
  /** `fn.length`, read once at registration (`firstArg: 'done-if-arity'`). */
  readonly arity: number
  readonly ordinal: number
  readonly owner: SuiteNode
  readonly timeoutMs: number | undefined
  /**
   * `true` for a hook the runtime added for itself (`LazyHost.addHook`, an eager lazy value's): no
   * test file declared it, so the lifecycle events never name it.
   */
  readonly synthetic: boolean
  /**
   * The test API a suite hook was registered through (`test.beforeAll` on an extended test): it
   * reads that API's file and worker fixtures. `undefined` for every other hook.
   */
  readonly definitions: DefinitionSet | undefined
  /** Where a hook with `definitions` was registered, for its errors (T5.9). */
  readonly definitionSite: ErrorSiteSource | undefined
  /**
   * The error a plain suite hook fails with when it names fixtures it can't have
   * (`definitions.plainSuiteHook: 'refuse-fixtures'`), built once at registration (T5.9).
   */
  readonly fixtureError: Error | undefined
  /** The captured callsite, until the tree is built and it is parsed into `location`. */
  site: Site | null
  /** Where the hook was registered (the first frame in the test file), filled when the tree is built. */
  location: SourceLocation | null
}

/**
 * Options a suite passes down to its children (Vitest's options object, merged into every child's
 * own). The mode keys come from options objects only: a chained `describe.only` passes nothing.
 */
export interface InheritedOptions {
  readonly timeout?: number | undefined
  /** The `retry` option, read once where it was given (`retryOf`). */
  readonly retry?: RetrySpec | undefined
  readonly repeats?: number | undefined
  readonly concurrent?: boolean | undefined
  readonly only?: boolean | undefined
  readonly skip?: boolean | undefined
  readonly todo?: boolean | undefined
  readonly tags: readonly string[]
  readonly meta: Readonly<Record<string, JsonValue>>
}

/** The fields suites and tests share while collecting. */
interface NodeBase {
  readonly name: string
  readonly site: Site | null
  /** The mode the code declared (`.only`, `.skip`, `.todo`), before focus and filters. */
  declared: RunMode | undefined
  /** The mode after focus and filters: what actually happens. */
  mode: RunMode
  /** Set at registration for a declared skip (`modifier`, or `condition` for `skipIf`/`runIf`). */
  skipReason: NodeSkipReason | undefined
  id: TaskId
  readonly each: boolean
  /** An error the node fails with before it runs (`.only` where the policy forbids it). */
  blocked?: unknown
  /** The parsed location, filled when the tree is built. */
  location?: SourceLocation | null
}

/** A file's root or a `describe` block. */
export interface SuiteNode extends NodeBase {
  readonly type: 'file' | 'suite'
  readonly parent: SuiteNode | null
  readonly file: FileState
  readonly children: Array<SuiteNode | TestNode>
  /** Each kind's hooks; an each-hook that joins after collection replaces its kind's array. */
  readonly hooks: { [K in DeclaredHookKind]: HookNode[] }
  readonly options: InheritedOptions
  /** `true`, `false`, or `undefined` when the code didn't say. */
  readonly concurrent: boolean | undefined
  /** The `shuffle` option as the suite resolves it (its own, else its parent's); `undefined` when no code said. */
  readonly shuffle: boolean | undefined
  /** The retry of the whole block (`Runtime.setDescribeRetry`), set while it is collected. */
  describeRetry: DescribeRetry | undefined
  /** The body, kept until it runs (deferred bodies run after the file has loaded). */
  body: UserFn | undefined
  readonly bodyArgs: readonly unknown[]
  readonly handle: SuiteHandle
  /** Set when the suite has no tests and `collect.emptyDescribe` fails it. */
  emptyError?: unknown
  /** The clone-safe task (the `FileTask` for the root), set when the tree is built. */
  task: SuiteTask | FileTask | undefined
  /**
   * Set when the executor starts running the suite (or skips it whole): from then on a registration
   * joins it only while `walking`.
   */
  started?: true
  /**
   * Whether the executor is walking the suite's children, which it reads live: a test that joins
   * the suite then runs after the children before it, as jest-circus's loop over a block's live
   * `children` runs one pushed while it runs. Once the walk ends nothing registered there would run,
   * so nothing joins.
   */
  walking?: boolean
}

/** A test. */
export interface TestNode extends NodeBase {
  readonly type: 'test'
  readonly parent: SuiteNode
  readonly fn: UserFn | undefined
  /** `fn.length`, read once at registration (`firstArg: 'done-if-arity'`); 0 without a function. */
  readonly arity: number
  /** Arguments a `.each`/`.for` row passes before the context or `done`. */
  readonly rowArgs: readonly unknown[] | undefined
  /** `.for` passes the context after the row; `.each` never passes one. */
  readonly passContext: boolean
  /** The fixtures of the test API it was registered through (`test.extend`, T5.9), if any. */
  readonly definitions: DefinitionSet | undefined
  readonly concurrent: boolean
  readonly expectFail: boolean
  /** The test's own timeout; `undefined` takes the file's default, else the policy's, when it runs. */
  readonly timeoutMs: number | undefined
  readonly retry: RetrySpec | undefined
  readonly repeats: number
  readonly tags: readonly string[]
  readonly meta: Readonly<Record<string, JsonValue>>
  fullName: readonly string[]
  dupIndex: number
  /** The clone-safe task, set when the tree is built. */
  task: TestTask | undefined
  /**
   * Under `focus.scope: 'file'`, in a file whose environment can place a registration
   * (`FileState.registrationTarget`): the test has no mode of its own and none from its block, so a
   * `.only` that joins the file while it runs skips it if it has not run (jest-circus skips a test
   * whose mode is `undefined` once `hasFocusedTests` is set).
   */
  modeless?: boolean
}

/** One file being collected and run. */
export interface FileState {
  /** Absolute path, as the caller gave it. */
  readonly path: string
  /** POSIX, relative to the project root. */
  readonly relativePath: string
  readonly root: SuiteNode
  readonly handle: FileHandle
  /** File-level errors: collection failures and the policy's file-failing errors. */
  readonly errors: unknown[]
  /** `true` once collection is over: later registrations are late. */
  collected: boolean
  readonly onCollected: Array<(file: FileHandle) => void>
  /** The file's lifecycle listener (an environment's `onTestEvent`), if it has one. */
  lifecycle: LifecycleListener | undefined
  /**
   * Where a registration made while the file runs may go, as its environment says
   * (`RunFileOptions.registrationTarget`), if it says.
   */
  registrationTarget?: (() => LifecycleRef | undefined) | undefined
  /** Under `focus.scope: 'file'`: whether a `.only` narrowed the file, as `finalize` found. */
  focused?: boolean
  /**
   * How many each-hooks (`beforeEach`, `afterEach`, `aroundEach`) joined a suite after collection:
   * the executor's per-suite list of a test's each-hooks is built again when it changes.
   */
  eachHooksJoined?: number
  /**
   * What a registration made while the file runs looks up, built on the first one: the file's
   * suites (no suite is added after collection) and how many of its tests have each full name
   * (`\0`-joined), which every joined test adds itself to. Each lookup is then one step, not a
   * walk of the whole tree.
   */
  joinIndex?: JoinIndex
  /** This file's suites by handle (`LazyHost.addHook` finds its suite here). */
  readonly suites: WeakMap<SuiteHandle, SuiteNode>
}

/** `FileState.joinIndex`. */
export interface JoinIndex {
  /** Each suite of the file, keyed by itself, so a ref an environment hands back finds its node. */
  readonly suites: ReadonlyMap<unknown, SuiteNode>
  /** How many of the file's tests have each full name, `\0`-joined. */
  readonly names: Map<string, number>
}

/**
 * What the current async context is running. One store per test attempt covers its each-hooks,
 * body and teardowns (LazyHost guarantee 1); each hook runs in a child store that shares `lazy`.
 */
export interface Store {
  /** The `CurrentTest` view. */
  readonly frame: Frame | undefined
  /** The `LazyHost` view; the same object for every hook of one test attempt. */
  readonly lazy: LazyFrame | undefined
  /** Set while a describe body (or the file's top level) is registering. */
  readonly collecting: SuiteNode | undefined
  /** Set inside a test attempt. */
  readonly attempt: AttemptState | undefined
  /** The hook running, if any. */
  readonly hook: RuntimeHookKind | undefined
  /**
   * Set by `Runtime.discardingRegistrations`: a test, suite or hook declared here (or in anything
   * started here) is dropped without a word.
   */
  readonly discarding?: true
}

/** An `onTestFinished`/`onTestFailed` callback. */
export interface TestCallback {
  readonly fn: UserFn
  readonly timeoutMs: number | undefined
}

/** One run (attempt) of a test, while it runs. */
export interface AttemptState {
  readonly test: TestNode
  /**
   * The test context, built on its first read (`Executor.#contextOf`): a policy that passes it to
   * no hook or body (Jest's) and no reader never pays for it.
   */
  ctx: TestContext | undefined
  /**
   * `this` for the attempt's `beforeEach`, body and `afterEach`: one object they share (jest-circus's
   * per-test `testContext`), or `undefined` under `firstArg: 'context'`.
   */
  readonly thisArg: object | undefined
  readonly run: TestRunHandle
  /** The one `LazyFrame` every hook, the body and the teardowns of this attempt run in. */
  readonly lazy: LazyFrame
  /** The attempt's `CurrentTest` frame; a hook's frame adds its hook to the same test and attempt. */
  readonly frame: Frame
  /** What `run.state` reports. */
  state: 'running' | 'cleanup' | 'done'
  readonly controller: AbortController
  readonly errors: unknown[]
  readonly onFinished: TestCallback[]
  readonly onFailed: TestCallback[]
  readonly teardowns: Array<() => unknown>
  /** `true` while `onTestFinished`/`onTestFailed` callbacks run (they may not add more). */
  inCallbacks: boolean
  /**
   * Set by `ctx.skip()`: the test ends as skipped, with this note, unless something failed. A
   * cancel (`RunFileOptions.signal`) sets it with `cancelled`, and the test is skipped as `cancelled`.
   */
  skipped: { readonly note: string | undefined; readonly cancelled?: true } | undefined
  /**
   * Gives up the call of the body that is pending now (its deadline's promise rejects with what it
   * is given, as a timeout does), set while an async body runs; `undefined` otherwise.
   */
  abandon: ((error: unknown) => void) | undefined
  /**
   * When the each-hooks and body must be done (`hooks.timeoutCountsTestTimeout`; `Infinity` for a
   * test with no timeout), set as the attempt starts; `undefined` when each call has its own.
   */
  deadline: number | undefined
  /** What its user calls are invoked with, built on its first call (`Executor.#invokeEnv`). */
  invokeEnv: InvokeEnv | undefined
  /** Whether this attempt runs in jest-circus's retry loop (`boundaryTurns.retryEnd`). */
  readonly retryLoop: boolean
  /** The test-scope fixtures set on its context, made on the first that is (T5.9). */
  fixtures: AttemptFixtures | undefined
}
