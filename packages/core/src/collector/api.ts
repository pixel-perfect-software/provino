// The global API the dialects re-export (Track 5 §Module boundaries → `index.ts`): chainable
// `describe`/`test` with `only`/`skip`/`todo`/`concurrent`/`fails`/`failing`, `skipIf`/`runIf`,
// `.each`/`.for`, and the hooks. Neutral names only; Jest's `fit`/`xit` aliases are dialect code.
import type { EachRowArgs, FileTask, SuiteTask, TestContext } from '@provino/types'
import { currentStore } from '../current/current-test.ts'
import { builderEntry, DefinitionSet, type FixtureOptions } from '../definitions/table.ts'
import { CoreError } from '../errors.ts'
import { addCallback } from '../executor/context.ts'
import type { DeclaredHookKind, SuiteNode } from '../internal/model.ts'
import type { Collector, EachTable, Flags, SuiteOptions, TestOptions } from './collector.ts'
import type { StackMarker } from './location.ts'

/**
 * A test body. Under `firstArg: 'context'` it receives the test context; the Jest dialect types
 * its own `done` form.
 * @public
 */
export type TestFunction<C extends object = object> = (context: WithFixtures<C>) => unknown

/**
 * The test context with the fixtures `C` on it; the plain context when there are none.
 * @public
 */
export type WithFixtures<C extends object> = [keyof C] extends [never]
  ? TestContext
  : TestContext & C

/**
 * `.each` over rows (array rows spread into arguments) or a tagged-template table.
 * @public
 */
export interface EachFunction<Register> {
  /** Takes a tagged-template table: a header row of names, then one row of values per case. */
  (
    table: TemplateStringsArray,
    ...values: readonly unknown[]
  ): Register extends 'test'
    ? (
        name: string,
        fn: (row: Readonly<Record<string, unknown>>) => unknown,
        timeoutMs?: number,
      ) => void
    : (
        name: string,
        body: (row: Readonly<Record<string, unknown>>) => unknown,
        timeoutMs?: number,
      ) => void
  /** Takes an array of rows; array rows spread into the body's arguments. */
  <const Row>(
    rows: readonly Row[],
  ): Register extends 'test'
    ? (name: string, fn: (...args: EachRowArgs<Row>) => unknown, timeoutMs?: number) => void
    : (name: string, body: (...args: EachRowArgs<Row>) => unknown, timeoutMs?: number) => void
}

/**
 * `.for` over rows: the row is passed unspread (and, for tests, the context second).
 * @public
 */
export type ForFunction<Register> = <const Row>(
  rows: readonly Row[],
) => Register extends 'test'
  ? (name: string, fn: (row: Row, context: TestContext) => unknown) => void
  : (name: string, body: (row: Row) => unknown) => void

/**
 * `test`/`it`: declares a test. Chain modifiers (`test.only.concurrent`), or pass options second.
 * @public
 */
export interface TestApi<C extends object = object> {
  /** Declares a test: a name, the body and an optional timeout in milliseconds. Whether a test with no body is a todo or an error depends on the dialect (`missingTestFn`). */
  (name: string | StackMarker, fn?: TestFunction<C>, timeoutMs?: number): void
  /** Declares a test with options as the second argument. */
  (name: string | StackMarker, options: TestOptions, fn?: TestFunction<C>): void
  /** Runs only this test (and other `only` ones) in the file. */
  readonly only: TestApi<C>
  /** Skips the test. */
  readonly skip: TestApi<C>
  /** Marks the test as todo. */
  readonly todo: TestApi<C>
  /** Runs the test concurrently with its siblings. */
  readonly concurrent: TestApi<C>
  /** Passes when the body fails (Vitest's name). */
  readonly fails: TestApi<C>
  /** Passes when the body fails (Jest's name). */
  readonly failing: TestApi<C>
  /** Skips the test when `condition` is truthy. */
  skipIf(condition: unknown): TestApi<C>
  /** Runs the test only when `condition` is truthy. */
  runIf(condition: unknown): TestApi<C>
  /** Declares one test for each row of a table; array rows spread into the body's arguments. */
  readonly each: EachFunction<'test'>
  /** Declares one test for each row of a table, passing the row whole. */
  readonly for: ForFunction<'test'>
}

/**
 * What a fixture passes its value to; the promise settles when the fixture's scope ends, and what
 * the fixture does after it is its cleanup.
 * @public
 */
export type FixtureUse<V> = (value: V) => Promise<void>

/**
 * A fixture function: it reads the keys it destructures from `context` and passes its value to
 * `use`.
 * @public
 */
export type FixtureFunction<V, C extends object> = (
  context: TestContext & C,
  use: FixtureUse<V>,
) => unknown

/**
 * One entry of `test.extend`'s object form: a value, a fixture function, or either with options.
 * @public
 */
export type FixtureEntry<V, C extends object> =
  | V
  | FixtureFunction<V, C>
  | readonly [V | FixtureFunction<V, C>, FixtureOptions]

/**
 * `test.extend`'s object form for the keys `T`, over the context `C` the test already has.
 * @public
 */
export type Fixtures<T extends object, C extends object = object> = {
  readonly [K in keyof T]: FixtureEntry<T[K], C & T>
}

/**
 * What a builder-form fixture gets beside the context.
 * @public
 */
export interface FixtureTools {
  /** Runs once the value's scope ends; call it at most once. */
  onCleanup(fn: () => unknown): void
}

/**
 * A builder-form fixture: it returns its value.
 * @public
 */
export type FixtureBuilder<V, C extends object> = (
  context: TestContext & C,
  tools: FixtureTools,
) => V

/**
 * `test` with fixtures: `extend` returns a test whose tests and hooks read the keys it adds;
 * `override` replaces keys in the describe block it is called in. Present only where
 * `CorePolicy.definitions.extendApi` is `expose`.
 * @public
 */
export interface FixtureTestApi<C extends object = object> extends TestApi<C> {
  /** Returns a test that also offers the fixtures given, as an object or as one key with a builder. */
  extend<T extends object>(fixtures: Fixtures<T, C>): FixtureTestApi<C & T>
  extend<K extends string, V>(
    key: K,
    build: FixtureBuilder<V, C>,
  ): FixtureTestApi<C & { readonly [P in K]: Awaited<V> }>
  extend<K extends string, V>(
    key: K,
    options: FixtureOptions,
    build: FixtureBuilder<V, C>,
  ): FixtureTestApi<C & { readonly [P in K]: Awaited<V> }>
  /** Replaces fixtures for the describe block this is called in (the whole file at the top level). */
  override(fixtures: { readonly [K in keyof C]?: FixtureEntry<C[K], C> }): void
  override<K extends keyof C & string>(key: K, build: FixtureBuilder<C[K] | Promise<C[K]>, C>): void
  /** A `beforeAll` that gets this test's file and worker fixtures first, the suite second. */
  beforeAll(fn: (context: C, suite: HookSuite) => unknown, timeoutMs?: number): void
  /** An `afterAll` that gets this test's file and worker fixtures first, the suite second. */
  afterAll(fn: (context: C, suite: HookSuite) => unknown, timeoutMs?: number): void
  /** Runs before each test, receiving the test context with the fixtures. */
  beforeEach(fn: (context: TestContext & C, suite: HookSuite) => unknown, timeoutMs?: number): void
  /** Runs after each test, receiving the test context with the fixtures. */
  afterEach(fn: (context: TestContext & C, suite: HookSuite) => unknown, timeoutMs?: number): void
  /** Wraps each test's hooks and body; call `runTest` exactly once. */
  aroundEach(
    fn: (runTest: () => Promise<void>, context: TestContext & C, suite: HookSuite) => unknown,
    timeoutMs?: number,
  ): void
  /** Wraps a suite's hooks and tests; call `runSuite` exactly once. */
  aroundAll(
    fn: (runSuite: () => Promise<void>, suite: HookSuite) => unknown,
    timeoutMs?: number,
  ): void
  /** The `describe` that declares suites for tests of this extended test. */
  readonly describe: SuiteApi
  /** Alias of `describe`. */
  readonly suite: SuiteApi
}

/**
 * A describe body. It may be async only where the policy awaits it (`asyncDescribe: 'await'`).
 * @public
 */
export type SuiteBody = () => unknown

/**
 * `describe`/`suite`: declares a block. Chain modifiers, or pass options second. A timeout third
 * is `{ timeout }`: the block's tests inherit it.
 * @public
 */
export interface SuiteApi {
  /** Declares a suite: a name, the body and an optional timeout its tests inherit. */
  (name: string | StackMarker, body?: SuiteBody, timeoutMs?: number): void
  /** Declares a suite with options as the second argument. */
  (name: string | StackMarker, options: SuiteOptions, body?: SuiteBody): void
  /** Runs only this suite (and other `only` ones) in the file. */
  readonly only: SuiteApi
  /** Skips the suite and everything in it. */
  readonly skip: SuiteApi
  /** Marks the suite as todo. */
  readonly todo: SuiteApi
  /** Runs the suite's tests concurrently. */
  readonly concurrent: SuiteApi
  /** Skips the suite when `condition` is truthy. */
  skipIf(condition: unknown): SuiteApi
  /** Runs the suite only when `condition` is truthy. */
  runIf(condition: unknown): SuiteApi
  /** Declares one suite for each row of a table; array rows spread into the body's arguments. */
  readonly each: EachFunction<'suite'>
  /** Declares one suite for each row of a table, passing the row whole. */
  readonly for: ForFunction<'suite'>
}

/**
 * The task a suite hook receives: the suite (or file) it's declared on, or the test's innermost
 * suite for each-hooks.
 * @public
 */
export type HookSuite = SuiteTask | FileTask

/**
 * The global functions a runtime provides. Dialects re-export them under their names.
 * @public
 */
export interface RuntimeApi {
  /** Declares a suite. */
  readonly describe: SuiteApi
  /** Alias of `describe`. */
  readonly suite: SuiteApi
  /** Declares a test. */
  readonly test: TestApi
  /** Alias of `test`. */
  readonly it: TestApi
  /** Runs once before the suite's tests. */
  beforeAll(fn: (suite: HookSuite) => unknown, timeoutMs?: number): void
  /** Runs once after the suite's tests. */
  afterAll(fn: (suite: HookSuite) => unknown, timeoutMs?: number): void
  /** Runs before each test. Whether it may return a function that runs as a teardown depends on the dialect (`hookReturnsCleanup`). */
  beforeEach(fn: (context: TestContext, suite: HookSuite) => unknown, timeoutMs?: number): void
  /** Runs after each test. */
  afterEach(fn: (context: TestContext, suite: HookSuite) => unknown, timeoutMs?: number): void
  /** Wraps each test's hooks and body; call `runTest` exactly once. `suite` is the test's innermost. */
  aroundEach(
    fn: (runTest: () => Promise<void>, context: TestContext, suite: HookSuite) => unknown,
    timeoutMs?: number,
  ): void
  /** Wraps a suite's hooks and tests; call `runSuite` exactly once. */
  aroundAll(
    fn: (runSuite: () => Promise<void>, suite: HookSuite) => unknown,
    timeoutMs?: number,
  ): void
  /** Runs after the current test (and its teardowns), last registered first. */
  onTestFinished(fn: (context: TestContext) => unknown, timeoutMs?: number): void
  /** Runs after the current test when it failed. */
  onTestFailed(fn: (context: TestContext) => unknown, timeoutMs?: number): void
}

type Args = { readonly options: object; readonly fn: unknown; readonly timeout: number | undefined }

/** `(name, fn, timeout)` or `(name, options, fn)`, as Vitest's `parseArguments`. */
function parseArguments(second: unknown, third: unknown): Args {
  if (typeof second === 'object' && second !== null) {
    if (typeof third === 'object' && third !== null) {
      throw new CoreError('CORE_INVALID_ARGUMENT', 'Pass options as the second argument only')
    }
    return { options: second, fn: third, timeout: undefined }
  }
  if (typeof third === 'object' && third !== null) {
    throw new CoreError(
      'CORE_INVALID_ARGUMENT',
      'Options go in the second argument: `test(name, options, fn)`',
    )
  }
  return { options: {}, fn: second, timeout: typeof third === 'number' ? third : undefined }
}

/** A describe's arguments: a number in the third position is `{ timeout }`, which its tests inherit (Vitest). */
function suiteArguments(second: unknown, third: unknown): { options: SuiteOptions; body: unknown } {
  const { options, fn, timeout } = parseArguments(second, third)
  const suiteOptions = options as SuiteOptions
  return { options: timeout === undefined ? suiteOptions : { ...suiteOptions, timeout }, body: fn }
}

/** A hook's registration function; a suite hook given `definitions` reads that test's fixtures. */
function hookOf(collector: Collector, kind: DeclaredHookKind, definitions?: DefinitionSet) {
  return function register(fn: unknown, timeoutMs?: number): void {
    collector.addHook(kind, fn, timeoutMs, register, definitions)
  }
}

/** What every test API shares with the global one: `describe` and the hooks that read no set. */
interface SharedParts {
  readonly describe: SuiteApi
  readonly suite: SuiteApi
  readonly beforeEach: (fn: unknown, timeoutMs?: number) => void
  readonly afterEach: (fn: unknown, timeoutMs?: number) => void
  readonly aroundEach: (fn: unknown, timeoutMs?: number) => void
  readonly aroundAll: (fn: unknown, timeoutMs?: number) => void
}

/** Builds the global API over a collector. */
export function createApi(collector: Collector): RuntimeApi {
  const expose = collector.policy.definitions.extendApi === 'expose'
  const shape = shapeOf(collector.policy.apiShape)
  const describe = makeSuite(collector, {}, shape, 'describe')
  const shared: SharedParts = {
    describe,
    suite: describe,
    beforeEach: hookOf(collector, 'beforeEach'),
    afterEach: hookOf(collector, 'afterEach'),
    aroundEach: hookOf(collector, 'aroundEach'),
    aroundAll: hookOf(collector, 'aroundAll'),
  }
  const test = makeTest(
    collector,
    {},
    expose ? new DefinitionSet(collector.definitions) : undefined,
    shared,
    shape,
    'test',
  )
  return {
    ...shared,
    test,
    it: test,
    beforeAll: hookOf(collector, 'beforeAll'),
    afterAll: hookOf(collector, 'afterAll'),
    onTestFinished(fn: unknown, timeoutMs?: number): void {
      addCallback(currentStore()?.attempt, 'onTestFinished', fn, timeoutMs)
    },
    onTestFailed(fn: unknown, timeoutMs?: number): void {
      addCallback(currentStore()?.attempt, 'onTestFailed', fn, timeoutMs)
    },
  }
}

const TEST_MODIFIERS = ['only', 'skip', 'todo', 'concurrent', 'fails', 'failing'] as const
const SUITE_MODIFIERS = ['only', 'skip', 'todo', 'concurrent'] as const

type Modifier = (typeof TEST_MODIFIERS)[number]

/**
 * The members of each node of the API under `CorePolicy.apiShape`, by the node's path (`test`,
 * `test.only`, `describe.skip`), in the order the list gives them; `undefined` for core's own
 * chain, where every node has every member.
 */
type Shape = ReadonlyMap<string, readonly string[]> | undefined

function shapeOf(paths: readonly string[] | null): Shape {
  if (paths === null) return undefined
  const members = new Map<string, string[]>()
  for (const path of paths) {
    const dot = path.lastIndexOf('.')
    if (dot < 0) continue
    const parent = path.slice(0, dot)
    const list = members.get(parent)
    if (list === undefined) members.set(parent, [path.slice(dot + 1)])
    else list.push(path.slice(dot + 1))
  }
  return members
}

function flagFor(modifier: Modifier): Flags {
  return modifier === 'failing' ? { fails: true } : { [modifier]: true }
}

function makeTest(
  collector: Collector,
  flags: Flags,
  definitions: DefinitionSet | undefined,
  shared: SharedParts,
  shape: Shape,
  path: string,
): TestApi {
  const spec = (name: unknown, second: unknown, third: unknown, entry: StackMarker) => {
    const title = collector.name(name, 'test', flags.todo === true)
    const { options, fn, timeout } = parseArguments(second, third)
    return {
      name: title,
      fn,
      options: options as TestOptions,
      flags,
      timeout,
      entry,
      definitions,
    }
  }
  const register = function test(name: unknown, second?: unknown, third?: unknown): void {
    collector.addTest(spec(name, second, third, register))
  }
  const api = chainable<TestApi>(
    register,
    TEST_MODIFIERS,
    flags,
    shape,
    path,
    (next, at) => makeTest(collector, next, definitions, shared, shape, at),
    (table, name, second, third, entry) =>
      collector.addTestTable(spec(name, second, third, entry), table),
  )
  if (definitions === undefined) return api
  // `extend` keeps this node's modifiers; the rest is the set's, built once (`fixtureParts`).
  return Object.assign(api, fixtureParts(collector, definitions, shared), {
    extend(fixtures: unknown, optionsOrValue?: unknown, maybeValue?: unknown): TestApi {
      const entries = builderEntry(definitions.env, fixtures, optionsOrValue, maybeValue)
      return makeTest(
        collector,
        flags,
        definitions.extend(entries, collecting(collector, 'extend')),
        shared,
        shape,
        path,
      )
    },
  })
}

/** The fixture API of each set: `override` and the suite hooks that read its fixtures. */
const partsOfSet = new WeakMap<DefinitionSet, object>()

/**
 * `override`, the hooks and `describe` on a test API, as Vitest 5.0.5's `createTaskCollector`
 * puts them (`runner/suite.ts`): `override` changes the set for the block being collected, and
 * `beforeAll`/`afterAll` read its file fixtures; the rest are the global API's own.
 */
function fixtureParts(
  collector: Collector,
  definitions: DefinitionSet,
  shared: SharedParts,
): object {
  let parts = partsOfSet.get(definitions)
  if (parts === undefined) {
    parts = {
      ...shared,
      override(fixtures: unknown, optionsOrValue?: unknown, maybeValue?: unknown): void {
        const entries = builderEntry(definitions.env, fixtures, optionsOrValue, maybeValue)
        definitions.override(entries, collecting(collector, 'override'))
      },
      beforeAll: hookOf(collector, 'beforeAll', definitions),
      afterAll: hookOf(collector, 'afterAll', definitions),
    }
    partsOfSet.set(definitions, parts)
  }
  return parts
}

/** The suite `test.extend` or `test.override` registers for: only while a file collects. */
function collecting(collector: Collector, what: string): SuiteNode {
  const suite = collector.collecting()
  if (suite === undefined) {
    throw new CoreError(
      'CORE_INVALID_ARGUMENT',
      `test.${what} can only be called while a file or a describe body is being collected`,
    )
  }
  return suite
}

function makeSuite(collector: Collector, flags: Flags, shape: Shape, path: string): SuiteApi {
  const spec = (name: unknown, second: unknown, third: unknown, entry: StackMarker) => {
    const { options, body } = suiteArguments(second, third)
    collector.checkSuiteBody(flags, options, body)
    const title = collector.name(name, 'describe', false)
    return { name: title, body, options, flags, entry }
  }
  const register = function describe(name: unknown, second?: unknown, third?: unknown): void {
    collector.addSuite(spec(name, second, third, register))
  }
  return chainable<SuiteApi>(
    register,
    SUITE_MODIFIERS,
    flags,
    shape,
    path,
    (next, at) => makeSuite(collector, next, shape, at),
    (table, name, second, third, entry) =>
      collector.addSuiteTable(spec(name, second, third, entry), table),
  )
}

/**
 * Makes `register` the chainable API: each modifier is a lazy getter returning the API with that
 * flag added (built on first use, then cached); `skipIf`/`runIf` add `conditionSkip` when the
 * condition says so; `each`/`for` return a function that registers one table (`addTable`).
 * Under a `shape` the node at `path` has only the members the shape names for it, in its order.
 */
function chainable<Api>(
  register: StackMarker,
  modifiers: readonly Modifier[],
  flags: Flags,
  shape: Shape,
  path: string,
  make: (flags: Flags, path: string) => Api,
  addTable: (
    table: EachTable,
    name: unknown,
    second: unknown,
    third: unknown,
    entry: StackMarker,
  ) => void,
): Api {
  const child = (name: string): string => `${path}.${name}`
  const modifierGetter = (modifier: Modifier): void => {
    let cached: Api | undefined
    Object.defineProperty(register, modifier, {
      enumerable: true,
      get(): Api {
        cached ??= make({ ...flags, ...flagFor(modifier) }, child(modifier))
        return cached
      },
    })
  }
  // A condition that doesn't skip is this API itself; the skipping one is built once, with this
  // node's members.
  let skipped: Api | undefined
  const skipIf = (condition: unknown): Api => {
    if (!condition) return api
    skipped ??= make({ ...flags, conditionSkip: true }, path)
    return skipped
  }
  const rows = (mode: 'each' | 'for') =>
    function rows(cases: unknown, ...values: readonly unknown[]) {
      const perRow = function each(name: unknown, second?: unknown, third?: unknown): void {
        addTable({ cases, values, mode }, name, second, third, perRow)
      }
      return perRow
    }
  const values: Readonly<Record<string, unknown>> = {
    skipIf,
    runIf: (condition: unknown): Api => skipIf(!condition),
    each: rows('each'),
    for: rows('for'),
  }
  const api = register as Api
  if (shape === undefined) {
    for (const modifier of modifiers) modifierGetter(modifier)
    Object.assign(register, values)
    return api
  }
  for (const name of shape.get(path) ?? []) {
    const modifier = modifiers.find((known) => known === name)
    if (modifier !== undefined) modifierGetter(modifier)
    else if (Object.hasOwn(values, name)) Object.assign(register, { [name]: values[name] })
    else {
      throw new CoreError(
        'CORE_INVALID_ARGUMENT',
        `The policy's apiShape names "${child(name)}", which is no member of the API`,
      )
    }
  }
  return api
}
