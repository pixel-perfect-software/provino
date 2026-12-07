// The collector (T5.3): `describe`/`test`/hook registration into a mutable tree, describe bodies
// run immediately or deferred, async bodies thrown or awaited, and late or nested registration.
// `finalize.ts` turns the tree into clone-safe `TaskNode`s after focus and filters.
import type {
  CollectErrorInfo,
  CorePolicy,
  FormatCollectError,
  FormatEachTitle,
  JsonValue,
  LifecycleEvent,
  LifecycleMode,
  RunMode,
} from '@provino/types'
import { currentStore, newStore, runInStore } from '../current/current-test.ts'
import { captureSite as captureDefinitionSite, type ErrorSite } from '../definitions/errors.ts'
import { suiteHookAccess } from '../definitions/resolve.ts'
import type { DefinitionEnv, DefinitionSet } from '../definitions/table.ts'
import { usedProps } from '../definitions/used-props.ts'
import { CoreError, type CoreErrorCode } from '../errors.ts'
import { resolveTimeout } from '../executor/deadline.ts'
import { callUser } from '../executor/user-call.ts'
import {
  type DeclaredHookKind,
  type FileState,
  type HookNode,
  type InheritedOptions,
  isSuiteHook,
  type Store,
  type SuiteNode,
  type TestNode,
  type UserFn,
} from '../internal/model.ts'
import { isThenable } from '../internal/thenable.ts'
import { type EachRow, eachRows } from './each.ts'
import {
  CALLER_FRAMES,
  captureSite,
  type Site,
  type StackMarker,
  TEST_FILE_FRAMES,
} from './location.ts'
import { isOpen, joinIndexOf, newSuiteNode } from './nodes.ts'
import { type RetryOption, retryOf } from './retry.ts'

/**
 * The options tests and describes both take as their second argument (Vitest's options object).
 * @public
 */
export interface CommonOptions {
  /** Timeout in milliseconds. A test or hook that gives its own keeps it. */
  readonly timeout?: number
  /** Retries a failing test: a count, or `{ count, delay, condition }` (`delay` in milliseconds before each retry, `condition` limits which failures retry). */
  readonly retry?: RetryOption
  /** How many extra times to run the test. Default 0. */
  readonly repeats?: number
  /** Run the test, or the suite's tests, concurrently with their siblings. */
  readonly concurrent?: boolean
  /** Skip the test or suite. */
  readonly skip?: boolean
  /** Run only this test or suite (and other `only` ones) in the file. */
  readonly only?: boolean
  /** Mark the test or suite as todo: it is listed and not run. */
  readonly todo?: boolean
  /** One tag or a list of tags, reported with the test. */
  readonly tags?: string | readonly string[]
  /** JSON metadata attached to the test or suite and reported with it. */
  readonly meta?: Readonly<Record<string, JsonValue>>
}

/**
 * Options a test takes as its second argument.
 * @public
 */
export interface TestOptions extends CommonOptions {
  /** The test passes when its body fails. */
  readonly fails?: boolean
}

/**
 * Options a describe takes as its second argument; its tests and nested describes inherit them,
 * `only`, `skip` and `todo` included.
 * @public
 */
export interface SuiteOptions extends CommonOptions {
  /** Whether the suite's children are shuffled in a run that shuffles. `false` keeps their declared order. */
  readonly shuffle?: boolean
}

/** Modifiers set by chaining (`test.only.concurrent`). */
export interface Flags {
  readonly only?: boolean
  readonly skip?: boolean
  readonly todo?: boolean
  readonly concurrent?: boolean
  readonly fails?: boolean
  readonly shuffle?: boolean
  /** `skipIf(true)`/`runIf(false)`: skipped, reason `condition`. */
  readonly conditionSkip?: boolean
}

/** What the collector needs from the runtime. */
export interface CollectorConfig {
  readonly policy: CorePolicy
  readonly formatEachTitle: FormatEachTitle
  /** Words an argument error (`collect.messages`); core's own words when absent. */
  readonly formatCollectError?: FormatCollectError | undefined
  readonly locations: boolean
  /**
   * A registration after collection, for the runtime to report. `chargedTo` is the file that
   * failed for it (`collect.lateRegistration: 'fail-file'`), which already has the error in its
   * `errors`: the file whose suite the registration was made in, else the file running now.
   * It may run inside a user's timer, so it must not throw.
   */
  readonly onLateRegistration: (error: CoreError, chargedTo: FileState | undefined) => void
  /**
   * A test or hook registered while its file ran, into a suite its environment named
   * (`FileState.registrationTarget`), already in the tree: for the runtime to finish and report.
   */
  readonly onJoined?: (file: FileState, node: TestNode | HookNode) => void
  /** What fixtures share across the runtime (T5.9): `NO_DEFINITIONS` for core's words alone. */
  readonly definitions: DefinitionEnv
}

/** The registration target behind the global API. One per runtime; one file at a time. */
export class Collector {
  readonly #config: CollectorConfig
  /** The file collecting or running now. */
  #file: FileState | undefined
  /** The suite whose body runs synchronously now (the file root while its module loads). */
  #pointer: SuiteNode | undefined
  /** Async describe bodies still settling (`asyncDescribe: 'await'` with immediate bodies). */
  readonly #pending: Array<Promise<unknown>> = []

  constructor(config: CollectorConfig) {
    this.#config = config
  }

  /** What every `DefinitionSet` of this runtime shares. */
  get definitions(): DefinitionEnv {
    return this.#config.definitions
  }

  /** The policy registrations follow. */
  get policy(): CorePolicy {
    return this.#config.policy
  }

  /** The file collecting or running now. */
  get file(): FileState | undefined {
    return this.#file
  }

  /** The suite registrations go to, if collection is open. Never a suite of a collected file. */
  collecting(): SuiteNode | undefined {
    const suite = this.#scope(currentStore())
    return isOpen(suite?.file) ? suite : undefined
  }

  /**
   * Collects one file: loads it through `load` with the file root open, runs deferred bodies,
   * and waits for async ones. Throws what the file's top level or a body threw, once every async
   * body has settled.
   */
  async collect(file: FileState, load: () => Promise<unknown>): Promise<void> {
    this.#file = file
    this.#pending.length = 0
    try {
      await this.#load(file, load)
      if (this.#config.policy.collect.describeBody === 'deferred') {
        await this.#runDeferred(file.root)
      }
      while (this.#pending.length > 0) await this.#pending.shift()
    } catch (error) {
      // Let every body of the failed file finish here, so none runs on into the next file.
      while (this.#pending.length > 0) await Promise.allSettled(this.#pending.splice(0))
      throw error
    }
  }

  /** Marks the file collected: later registrations are late. */
  close(file: FileState): void {
    file.collected = true
  }

  /** Clears the active file once it has run. */
  release(file: FileState): void {
    if (this.#file === file) this.#file = undefined
  }

  /** Registers a test (or one `.each`/`.for` row's test). */
  addTest(spec: TestSpec): void {
    // The arguments are checked before the call asks whether a test is running (jest-circus checks
    // them synchronously, the nesting later), so a bad call throws inside a running test too.
    this.#checkFn('test', spec.flags, spec.options, spec.fn)
    const parent = this.#target('test', true)
    if (parent === undefined) return
    const { policy } = this.#config
    let fn = spec.fn
    const inherited = parent.options
    let declared = this.#declare(spec.flags, spec.options, inherited, fn)
    // `collect.todo: 'empty-test'`: a todo is a test whose body is an empty function, so it runs
    // between the hooks and passes.
    if (declared === 'todo' && policy.collect.todo === 'empty-test') {
      declared = undefined
      fn = emptyTodoBody
    }
    const timeout = resolveTimeout(
      policy.timeouts,
      spec.timeout ?? spec.options.timeout ?? inherited.timeout,
    )
    const test: TestNode = {
      type: 'test',
      name: spec.name,
      parent,
      // A `.failing` test reports its definition's frames if it passes (jest-circus's `asyncError`).
      site: this.#site(spec.entry, spec.flags.fails === true || spec.options.fails === true),
      declared,
      mode: declared ?? 'run',
      skipReason:
        spec.flags.conditionSkip === true
          ? 'condition'
          : declared === 'skip'
            ? 'modifier'
            : undefined,
      id: '' as TestNode['id'],
      each: spec.each !== undefined,
      fn: fn as UserFn | undefined,
      arity: typeof fn === 'function' ? fn.length : 0,
      rowArgs: spec.each?.args,
      passContext: spec.each?.passContext ?? true,
      definitions: spec.definitions,
      concurrent: spec.flags.concurrent ?? spec.options.concurrent ?? inherited.concurrent ?? false,
      expectFail: spec.flags.fails === true || spec.options.fails === true,
      timeoutMs: timeout,
      retry: retryOf(spec.options.retry, inherited.retry, policy.retry),
      repeats: spec.options.repeats ?? inherited.repeats ?? 0,
      tags: mergeTags(inherited.tags, spec.options.tags),
      meta: { ...inherited.meta, ...spec.options.meta },
      fullName: [],
      dupIndex: 0,
      task: undefined,
    }
    parent.children.push(test)
    const life = parent.file.lifecycle
    if (life !== undefined) {
      notify(life, {
        type: 'define-test',
        ref: test,
        parent,
        fn: test.fn,
        mode: lifecycleMode(declared),
        concurrent: test.concurrent,
        failing: test.expectFail,
        timeoutMs: test.timeoutMs,
      })
    }
    if (parent.file.collected) this.#config.onJoined?.(parent.file, test)
  }

  /** Registers one test per row of a `.each`/`.for` table, or the test an invalid table fails. */
  addTestTable(spec: TestSpec, table: EachTable): void {
    const rows = this.#rows(table, spec.name, spec.fn)
    if (rows instanceof CoreError) {
      this.addTest({ ...spec, fn: failWith(rows) })
      return
    }
    const passContext = table.mode === 'for'
    for (const row of rows) {
      this.addTest({ ...spec, name: row.title, each: { args: row.args, passContext } })
    }
  }

  /** A describe's body argument, checked as `addSuite` checks it: jest-circus looks at the body before the name. */
  checkSuiteBody(flags: Flags, own: ModeOptions, body: unknown): void {
    this.#checkFn('describe', flags, own, body)
  }

  /** Registers a describe block and runs (or defers) its body. */
  addSuite(spec: SuiteSpec): void {
    this.#checkFn('describe', spec.flags, spec.options, spec.body)
    const parent = this.#target('describe')
    if (parent === undefined) return
    const inherited = parent.options
    const declared = this.#declare(spec.flags, spec.options, inherited, spec.body)
    const options = inheritOptions(
      inherited,
      spec.options,
      spec.flags.concurrent,
      this.#config.policy.retry,
    )
    const suite = newSuiteNode({
      type: 'suite',
      name: spec.name,
      parent,
      file: parent.file,
      site: this.#site(spec.entry),
      declared,
      conditionSkip: spec.flags.conditionSkip === true,
      each: spec.each !== undefined,
      options,
      // A describe inside a concurrent one is concurrent too, unless it says otherwise (Vitest), so
      // the executor groups it with its concurrent siblings.
      concurrent: options.concurrent,
      shuffle: spec.flags.shuffle === true ? true : (spec.options.shuffle ?? parent.shuffle),
      body: spec.body as UserFn | undefined,
      bodyArgs: spec.each?.args ?? [],
    })
    parent.children.push(suite)
    if (this.#config.policy.collect.describeBody === 'immediate') {
      const settled = this.#runBody(suite)
      if (settled !== undefined) this.#track(settled)
    }
  }

  /** Registers one describe per row of a `.each`/`.for` table, or the test an invalid table fails. */
  addSuiteTable(spec: SuiteSpec, table: EachTable): void {
    const rows = this.#rows(table, spec.name, spec.body)
    if (rows instanceof CoreError) {
      const { name, options, flags, entry } = spec
      this.addTest({ name, fn: failWith(rows), options, flags, timeout: undefined, entry })
      return
    }
    for (const row of rows) this.addSuite({ ...spec, name: row.title, each: { args: row.args } })
  }

  /** Registers a hook on the current suite. */
  addHook(
    kind: DeclaredHookKind,
    fn: unknown,
    timeout: unknown,
    entry: StackMarker,
    definitions?: DefinitionSet,
  ): void {
    if (typeof fn !== 'function') {
      throw this.#argumentError('CORE_INVALID_ARGUMENT', {
        kind: 'invalid-fn',
        subject: 'hook',
        received: fn,
        message: `"${kind}" expects a function, got ${typeof fn}`,
      })
    }
    const owner = this.#target(kind, true)
    if (owner === undefined) return
    // A suite reads its `*All` hooks once, as it starts (jest-circus's `getAllHooksForDescribe`), so
    // one that joins a running suite is announced to the listener and never runs.
    const hooks = owner.started === true && isSuiteHook(kind) ? [] : owner.hooks[kind]
    const hook: HookNode = {
      kind,
      fn: fn as UserFn,
      arity: (fn as UserFn).length,
      ordinal: hooks.length,
      owner,
      timeoutMs: resolveTimeout(
        this.#config.policy.timeouts,
        typeof timeout === 'number' ? timeout : undefined,
      ),
      synthetic: false,
      definitions,
      definitionSite: definitions === undefined ? undefined : captureDefinitionSite(entry),
      fixtureError:
        definitions === undefined ? this.#refusal(kind, fn as UserFn, entry) : undefined,
      site: this.#site(entry),
      location: null,
    }
    // An each-hook that joins after collection replaces its suite's array, so an attempt already
    // running keeps the hooks it started with (`HookLevel`) and the native path never copies.
    if (owner.file.collected && !isSuiteHook(kind)) owner.hooks[kind] = [...hooks, hook]
    else hooks.push(hook)
    const life = owner.file.lifecycle
    if (life !== undefined) {
      notify(life, {
        type: 'define-hook',
        hook,
        owner,
        kind,
        fn: hook.fn,
        timeoutMs: hook.timeoutMs,
      })
    }
    if (owner.file.collected) {
      if (!isSuiteHook(kind)) owner.file.eachHooksJoined = (owner.file.eachHooksJoined ?? 0) + 1
      this.#config.onJoined?.(owner.file, hook)
    }
  }

  /**
   * The error a plain suite hook fails with under `definitions.plainSuiteHook: 'refuse-fixtures'`
   * (Vitest 5.0.5's `validateSuiteHook`, `runner/fixture.ts` L619-L635), read once here: a first
   * parameter (the second for `aroundAll`, after `runSuite`) that is a name is a parse error, one
   * that is an object pattern an access error, both with the stack in the header form at the
   * hook's site. `undefined` when the hook is fine, or the policy passes the suite there.
   */
  #refusal(kind: DeclaredHookKind, fn: UserFn, entry: StackMarker): Error | undefined {
    if (!isSuiteHook(kind)) return undefined
    if (this.#config.policy.definitions.plainSuiteHook !== 'refuse-fixtures') return undefined
    const words = this.#config.definitions
    const index = kind === 'aroundAll' ? 1 : 0
    let props: ReadonlySet<string>
    try {
      props = usedProps(fn, words, { index, suiteHook: kind })
    } catch {
      // Read again at the hook's site, so the error the hook throws has its stack there.
      const site: ErrorSite = { error: captureDefinitionSite(entry), mode: 'header' }
      try {
        usedProps(fn, words, { index, suiteHook: kind, site })
      } catch (error) {
        return error instanceof Error ? error : new Error(String(error))
      }
      return undefined
    }
    if (props.size === 0) return undefined
    return suiteHookAccess(words, kind, props, {
      error: captureDefinitionSite(entry),
      mode: 'header',
    })
  }
  /** Adds a hook at the end of a suite's list, for `LazyHost.addHook` (eager lazy values). */
  appendHook(owner: SuiteNode, kind: 'beforeEach' | 'beforeAll', fn: () => unknown): void {
    const hooks = owner.hooks[kind]
    hooks.push({
      kind,
      fn,
      arity: fn.length,
      ordinal: hooks.length,
      owner,
      timeoutMs: undefined,
      synthetic: true,
      definitions: undefined,
      definitionSite: undefined,
      fixtureError: undefined,
      site: null,
      location: null,
    })
  }

  /** The suite the running code registers into, whether or not its file is still collecting. */
  #scope(store: Store | undefined): SuiteNode | undefined {
    if (store?.collecting !== undefined) return store.collecting
    if (store?.attempt !== undefined || store?.hook !== undefined) return undefined
    return this.#pointer
  }

  async #load(file: FileState, load: () => Promise<unknown>): Promise<void> {
    this.#pointer = file.root
    try {
      await runInStore(collectStore(file.root), load)
    } finally {
      this.#pointer = undefined
    }
  }

  /**
   * Where a registration goes: the collecting suite, or `undefined` after a late registration
   * was charged (`collect.lateRegistration`) and reported. Throws for a registration inside a
   * running test. A test or hook (`joins`) that would be refused asks the running file's
   * environment first (`#joined`), so a registration made during collection costs nothing more.
   */
  #target(what: string, joins = false): SuiteNode | undefined {
    const store = currentStore()
    if (store?.discarding === true) return undefined
    if (store?.attempt !== undefined) {
      const joined = joins ? this.#joined() : undefined
      if (joined !== undefined) return joined
      const error = new CoreError(
        'CORE_NESTED_REGISTRATION',
        `"${what}" cannot be called inside a running test ("${store.attempt.test.name}")`,
      )
      if (this.#config.policy.collect.nestedInTest === 'throw') throw error
      store.attempt.errors.push(error)
      return undefined
    }
    const suite = this.#scope(store)
    if (suite !== undefined && isOpen(suite.file)) return suite
    const joined = joins ? this.#joined() : undefined
    if (joined !== undefined) return joined
    // An async describe continuation or a timer in a describe body belongs to its suite's file,
    // which may not be the file running now. Never thrown: this may run in a user's timer.
    const file = suite?.file ?? this.#file
    const error = new CoreError(
      'CORE_LATE_REGISTRATION',
      file === undefined
        ? `"${what}" was called outside a test file's collection`
        : `Cannot add "${what}" after tests have started running. Tests and hooks must be defined during collection.`,
    )
    const chargedTo =
      this.#config.policy.collect.lateRegistration === 'fail-file' ? file : undefined
    chargedTo?.errors.push(error)
    this.#config.onLateRegistration(error, chargedTo)
    return undefined
  }

  /**
   * The suite a registration made while the file runs joins, when the file's environment names one
   * (`FileState.registrationTarget`): a suite of the running file, collected, that has not started
   * or whose children the executor is still walking (`SuiteNode.walking`: the new test runs after
   * them). Anything else (no answer, the file root, another file's node, a suite skipped whole or
   * whose walk is over, where jest-circus would never run it) is `undefined`, and the registration
   * is refused as before.
   */
  #joined(): SuiteNode | undefined {
    const file = this.#file
    if (file === undefined || !file.collected) return undefined
    const ref = file.registrationTarget?.()
    if (ref === undefined || ref.type !== 'suite') return undefined
    const suite = joinIndexOf(file).suites.get(ref)
    if (suite === undefined || suite.task === undefined) return undefined
    if (suite.started === true && suite.walking !== true) return undefined
    return suite
  }

  /**
   * A registration's declared mode. Under `missingTestFn: 'todo'` only a registration that
   * declares no mode becomes a todo: `.skip` stays skipped, and `.only` keeps its focus (and fails
   * when it runs, having no function).
   */
  #declare(
    flags: Flags,
    own: ModeOptions,
    inherited: ModeOptions,
    fn: unknown,
  ): RunMode | undefined {
    const declared = declaredMode(flags, own, inherited)
    if (fn !== undefined || declared === 'todo') return declared
    // `missingTestFn: 'throw'` threw in `#checkFn` already, unless the suite made it a todo.
    return declared ?? 'todo'
  }

  /**
   * A test's or describe's name as a string. Under `collect.names: 'descriptor'` a name that isn't
   * a string, number, `undefined` or named function throws, and under `collect.todoWithFn: 'throw'`
   * a todo's name must be a string (jest-circus's `test.todo` checks that first).
   */
  name(name: unknown, subject: 'test' | 'describe', todo: boolean): string {
    const { collect } = this.#config.policy
    if (todo && collect.todoWithFn === 'throw' && typeof name !== 'string') {
      throw this.#todoError(name)
    }
    if (collect.names === 'descriptor' && !isDescriptor(name)) {
      throw this.#argumentError('CORE_INVALID_ARGUMENT', {
        kind: 'invalid-name',
        subject,
        received: name,
        message: `A ${subject} name must be a string, a number or a named function, got ${typeof name}`,
      })
    }
    return formatName(name)
  }

  /**
   * A test's or describe's function argument, checked before the registration looks for its
   * suite: a todo with one (`collect.todoWithFn: 'throw'`), none (`missingTestFn: 'throw'`), or
   * one that isn't a function. The mode is read from the suite collecting now (none inside a
   * running test), as `#declare` reads it from the suite the registration joins.
   */
  #checkFn(subject: 'test' | 'describe', flags: Flags, own: ModeOptions, fn: unknown): void {
    const { policy } = this.#config
    const checksTodo = fn !== undefined && policy.collect.todoWithFn === 'throw'
    const checksMissing = fn === undefined && policy.missingTestFn === 'throw'
    if (checksTodo || checksMissing) {
      const store = currentStore()
      const inherited: ModeOptions =
        store?.attempt === undefined ? (this.#scope(store)?.options ?? {}) : {}
      const declared = declaredMode(flags, own, inherited)
      if (checksTodo && declared === 'todo') throw this.#todoError(fn)
      if (checksMissing && declared !== 'todo') {
        throw this.#argumentError('CORE_MISSING_TEST_FN', {
          kind: 'missing-fn',
          subject,
          received: fn,
          message: 'Missing second argument. It must be a callback function.',
        })
      }
    }
    if (fn !== undefined && typeof fn !== 'function') {
      throw this.#argumentError('CORE_INVALID_ARGUMENT', {
        kind: 'invalid-fn',
        subject,
        received: fn,
        message: `A ${subject === 'test' ? 'test function' : 'describe body'} must be a function, got ${typeof fn}`,
      })
    }
  }

  #todoError(received: unknown): Error {
    return this.#argumentError('CORE_TODO_WITH_FN', {
      kind: 'todo-arguments',
      subject: 'test',
      received,
      message: 'Todo must be called with only a description.',
    })
  }

  /**
   * An argument error: core's own words on a `CoreError`, or the policy's (`collect.messages`) on
   * a plain `Error` that keeps the code.
   */
  #argumentError(code: CoreErrorCode, info: CollectErrorInfo): Error {
    const format = this.#config.formatCollectError
    if (format === undefined) return new CoreError(code, info.message)
    return Object.assign(new Error(format(info)), { code })
  }

  /** A registration's callsite, with the frames `locationFrame` needs. */
  #site(entry: StackMarker, deep = false): Site | null {
    const frames =
      deep || this.#config.policy.locationFrame === 'test-file' ? TEST_FILE_FRAMES : CALLER_FRAMES
    return captureSite(entry, this.#config.locations, frames)
  }

  /**
   * A table's registrations, titled by the policy's `formatEachTitle`. Under
   * `collect.eachTableError: 'failing-test'` an invalid table, or a missing function, gives the
   * error its one failing test reports instead (jest-each); `'lenient'` reads what it can, and a
   * missing function is left to `missingTestFn` (Vitest).
   */
  #rows(table: EachTable, name: string, fn: unknown): EachRegistration[] | CoreError {
    const strict = this.#config.policy.collect.eachTableError === 'failing-test'
    if (strict && fn === undefined) {
      return new CoreError('CORE_INVALID_EACH_TABLE', '`.each` was called without a test function')
    }
    const rows = strict ? strictRows(table) : eachRows(table.cases, table.values, false)
    if (rows instanceof CoreError) return rows
    return rows.map((row, index) => ({
      // `.for` titles a row that is `null` or `undefined` as an empty one, where `.each` has `[null]`.
      title: this.#config.formatEachTitle(
        name,
        table.mode === 'for' && row.item == null ? [] : row.row,
        index,
        row.kind,
      ),
      args: table.mode === 'for' ? [row.item] : row.args,
    }))
  }

  /**
   * Keeps an async body for `collect` to await. It is handled at once, so a rejection while
   * another body is awaited, or after the file has already failed, is never unhandled.
   */
  #track(body: Promise<unknown>): void {
    void body.catch(() => undefined)
    this.#pending.push(body)
  }

  /** Runs a body; returns its promise when the policy awaits async bodies. */
  #runBody(suite: SuiteNode): Promise<unknown> | undefined {
    const life = suite.file.lifecycle
    if (life === undefined) return this.#runBodyOnly(suite)
    const { parent } = suite
    if (parent !== null) {
      notify(life, {
        type: 'define-suite-start',
        ref: suite,
        parent,
        mode: lifecycleMode(suite.declared),
      })
    }
    const settled = this.#runBodyOnly(suite)
    const end = (): void => {
      if (parent !== null) {
        notify(life, { type: 'define-suite-end', ref: suite, mode: lifecycleMode(suite.declared) })
      }
    }
    if (settled === undefined) end()
    else void settled.then(end, () => undefined)
    return settled
  }

  #runBodyOnly(suite: SuiteNode): Promise<unknown> | undefined {
    const body = suite.body
    suite.body = undefined
    if (body === undefined) return undefined
    const result = runInStore(collectStore(suite), () => callUser(body, undefined, suite.bodyArgs))
    if (isThenable(result)) {
      if (this.#config.policy.asyncDescribe === 'throw') {
        // Settle it quietly: the error below is what the user sees.
        void Promise.resolve(result).catch(() => undefined)
        throw new CoreError(
          'CORE_ASYNC_DESCRIBE',
          'Returning a Promise from "describe" is not supported. Tests must be defined synchronously.',
        )
      }
      return Promise.resolve(result)
    }
    if (result !== undefined && this.#config.policy.collect.describeReturnValue === 'error') {
      throw new CoreError(
        'CORE_DESCRIBE_RETURN_VALUE',
        'A "describe" callback must not return a value.',
      )
    }
    return undefined
  }

  /** Deferred bodies: parents before children, depth first in declaration order (Vitest). */
  async #runDeferred(suite: SuiteNode): Promise<void> {
    for (const child of [...suite.children]) {
      if (child.type === 'test') continue
      const settled = this.#runBody(child)
      if (settled !== undefined) await settled
      await this.#runDeferred(child)
    }
  }
}

/** One test registration. */
export interface TestSpec {
  readonly name: string
  readonly fn: unknown
  readonly options: TestOptions
  readonly flags: Flags
  /** A timeout given as the third argument. */
  readonly timeout: number | undefined
  readonly entry: StackMarker
  readonly each?: { readonly args: readonly unknown[]; readonly passContext: boolean }
  /** The fixtures of the test API it was registered through (`test.extend`). */
  readonly definitions?: DefinitionSet | undefined
}

/** One describe registration. */
export interface SuiteSpec {
  readonly name: string
  readonly body: unknown
  readonly options: SuiteOptions
  readonly flags: Flags
  readonly entry: StackMarker
  readonly each?: { readonly args: readonly unknown[] }
}

/** A `.each`/`.for` call: the table, the values a tagged template interpolates, and which call. */
export interface EachTable {
  readonly cases: unknown
  readonly values: readonly unknown[]
  readonly mode: 'each' | 'for'
}

/** One row's registration: its title and the arguments it passes. */
interface EachRegistration {
  readonly title: string
  readonly args: readonly unknown[]
}

/** The options that set a mode. */
interface ModeOptions {
  readonly only?: boolean | undefined
  readonly skip?: boolean | undefined
  readonly todo?: boolean | undefined
}

/** A declared mode as the lifecycle events carry it: `run` is no declaration. */
function lifecycleMode(declared: RunMode | undefined): LifecycleMode {
  return declared === 'run' ? undefined : declared
}

/** Calls the file's listener from synchronous code: what it returns is not awaited, as circus's `dispatchSync`. */
function notify(listener: (event: LifecycleEvent) => unknown, event: LifecycleEvent): void {
  void listener(event)
}

function collectStore(suite: SuiteNode): Store {
  return newStore({ collecting: suite })
}

/**
 * Chained flags first, then the options (a registration's own over its suite's, as Vitest's
 * `assignDefined` merges them); `only` wins over `skip`, which wins over `todo`.
 */
function declaredMode(flags: Flags, own: ModeOptions, inherited: ModeOptions): RunMode | undefined {
  if (flags.only === true || (own.only ?? inherited.only) === true) return 'only'
  if (
    flags.skip === true ||
    flags.conditionSkip === true ||
    (own.skip ?? inherited.skip) === true
  ) {
    return 'skip'
  }
  if (flags.todo === true || (own.todo ?? inherited.todo) === true) return 'todo'
  return undefined
}

/** A registration's mode options merged over its suite's, as Vitest's `assignDefined` merges them. */
function modeOptions(inherited: InheritedOptions, own: ModeOptions): ModeOptions {
  return {
    only: own.only ?? inherited.only,
    skip: own.skip ?? inherited.skip,
    todo: own.todo ?? inherited.todo,
  }
}

/**
 * What a describe passes down: its options over its parent's, and a chained `.concurrent`, which
 * is `{ concurrent: true }` (Vitest).
 */
function inheritOptions(
  inherited: InheritedOptions,
  own: SuiteOptions,
  chainedConcurrent: boolean | undefined,
  retryPolicy: CorePolicy['retry'],
): InheritedOptions {
  return {
    ...modeOptions(inherited, own),
    timeout: own.timeout ?? inherited.timeout,
    // Read here, so a wrong `retry` fails the describe, not each of its tests.
    retry: retryOf(own.retry, inherited.retry, retryPolicy),
    repeats: own.repeats ?? inherited.repeats,
    concurrent: chainedConcurrent ?? own.concurrent ?? inherited.concurrent,
    tags: mergeTags(inherited.tags, own.tags),
    meta: { ...inherited.meta, ...own.meta },
  }
}

/** A strict read of a table, with what makes it invalid returned as the error its test fails. */
function strictRows(table: EachTable): EachRow[] | CoreError {
  try {
    return eachRows(table.cases, table.values, true)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return new CoreError('CORE_INVALID_EACH_TABLE', message, { cause: error })
  }
}

/** The body of the test an invalid table registers. */
function failWith(error: CoreError): () => never {
  return () => {
    throw error
  }
}

function mergeTags(
  inherited: readonly string[],
  own: string | readonly string[] | undefined,
): readonly string[] {
  if (own === undefined) return inherited
  const list = typeof own === 'string' ? [own] : own
  return [...new Set([...inherited, ...list])]
}

/** A name jest-util's `convertDescriptorToString` takes: a string, number, `undefined` or named function. */
function isDescriptor(name: unknown): boolean {
  switch (typeof name) {
    case 'function':
      return name.name !== ''
    case 'string':
    case 'number':
    case 'undefined':
      return true
    default:
      return false
  }
}

/** A registration's name: a function or class gives its name, anything else its string. */
export function formatName(name: unknown): string {
  if (typeof name === 'function') return name.name
  return String(name)
}

/** The body a todo runs under `collect.todo: 'empty-test'` (jest-circus gives a todo `() => {}`). */
function emptyTodoBody(): void {}
