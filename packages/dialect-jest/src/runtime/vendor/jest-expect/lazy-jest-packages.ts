// Jest's `jest-matcher-utils`, `jest-message-util` and `jest-util`, loaded on first use (T7.12),
// and `jest-diff` for the snapshot printer's diffs.
//
// The vendored matchers print their messages with these packages, but a passing assertion prints
// nothing. Loaded at import, `jest-message-util` costs about 21 ms of a cold start and
// `jest-matcher-utils` about 14 (they pull Chalk, `jest-diff`, Babel's code frame and
// `graceful-fs`), which is most of what separates the worker-side `expect` from T7.12's 40 ms. So
// each name here is a stand-in that calls the real function on the first call, through a
// synchronous `require` of the same package at the same pinned version (DECISIONS D18): every
// message stays byte-identical, and nothing is forked or re-vendored.
//
// A function stands in as a function, and Chalk's colour functions (`RECEIVED_COLOR` and the
// rest, which also carry `.bold`) as a function whose other properties read through.
import { createRequire } from 'node:module'
import type * as MatcherUtils from 'jest-matcher-utils'
import type * as MessageUtil from 'jest-message-util'
import type * as JestUtil from 'jest-util'
import { JestRealmPatchError, patchRealmAware, type RealmPatchProblems } from '../file-realm.ts'

const require = createRequire(import.meta.url)

// What these packages do when they first load stays at load time, as when they were imported:
// the first assertion to fail in a test must not be where it happens. Chalk fixes its colour level
// from `supports-color`, which reads FORCE_COLOR, NO_COLOR and the terminal when it first loads (and
// Chalk reads nothing else, so loading `supports-color` alone is enough, and about 1.5 ms cheaper
// than loading Chalk, `ansi-styles` and `color-convert`), and
// `picocolors`, which Babel's code frame uses, reads the same; `graceful-fs` patches the real
// `fs.close`, `fs.closeSync`, `process.cwd` and `process.chdir`. A test that sets FORCE_COLOR or
// spies on `fs` would otherwise change what the first failure prints, or have its spy wrapped.
// Each is loaded from the package that depends on it, so it is the one instance that package
// later uses. Only these few leaf modules: the heavy parts (`jest-diff`, the code frame itself,
// `micromatch`, `jest-util`) stay deferred.
function resolveFrom(from: string, name: string): string {
  return createRequire(from).resolve(name)
}
function loadFrom(from: string, name: string): void {
  createRequire(from)(name)
}
const matcherUtilsPath = require.resolve('jest-matcher-utils')
const messageUtilPath = require.resolve('jest-message-util')
// Both packages read the colour level from the same Chalk in every ordinary install: resolve it
// from each (a different copy is its own instance and is loaded too), then load the one
// `supports-color` once.
const chalkOfMatcherUtils = resolveFrom(matcherUtilsPath, 'chalk')
const chalkOfMessageUtil = resolveFrom(messageUtilPath, 'chalk')
loadFrom(chalkOfMatcherUtils, 'supports-color')
if (chalkOfMessageUtil !== chalkOfMatcherUtils) loadFrom(chalkOfMessageUtil, 'supports-color')
loadFrom(messageUtilPath, 'graceful-fs')
loadFrom(resolveFrom(messageUtilPath, '@babel/code-frame'), 'picocolors')

/** A loader that runs once, on the first call. */
function once<T>(load: () => T): () => T {
  let value: T | undefined
  return () => {
    value ??= load()
    return value
  }
}

/**
 * The copies of `@jest/get-type` and `pretty-format` the package at `path` uses, made to see the
 * file's realm (`../file-realm.ts`), as Jest's own run in the test file's context. What could not be
 * done is returned: as the packages load (below) it is dropped, since off the `realm` tier the
 * wrappers change nothing and at it `ensureRealmAware` has already failed the file.
 */
function realmAwareFrom(path: string): RealmPatchProblems {
  const load = createRequire(path)
  return patchRealmAware((name) => load(name))
}

/** Where `jest-matcher-utils` resolves `jest-diff`: the copy it and the snapshot printer use. */
const jestDiffPath = (): string => resolveFrom(matcherUtilsPath, 'jest-diff')

/** The error `ensureRealmAware` throws, or `null` once the patch worked: decided once a worker. */
let realmPatch: JestRealmPatchError | null | undefined

/**
 * Makes the copies jest-matcher-utils and jest-diff will read realm-aware now, without loading
 * either package (only the two small ones they read, from where each resolves them), and throws
 * `JestRealmPatchError` when that can't be done. Called for each file at the `realm` tier, before it
 * runs (`jestModuleScope`'s `onFileRealm`): the patch is tried once, and a failure fails every
 * such file with the same error. No other tier calls it.
 * @internal
 */
export function ensureRealmAware(): void {
  if (realmPatch === undefined) {
    let problems: RealmPatchProblems
    try {
      problems = [...realmAwareFrom(matcherUtilsPath), ...realmAwareFrom(jestDiffPath())]
    } catch (error) {
      problems = [`jest-diff could not be found (${error instanceof Error ? error.message : String(error)})`]
    }
    realmPatch = problems.length === 0 ? null : new JestRealmPatchError(problems)
  }
  if (realmPatch !== null) throw realmPatch
}

/** The real `jest-matcher-utils`. */
const matcherUtils: () => typeof MatcherUtils = once(() => {
  const loaded = require('jest-matcher-utils') as typeof MatcherUtils
  realmAwareFrom(matcherUtilsPath)
  realmAwareFrom(jestDiffPath())
  return loaded
})

/** The real `jest-message-util`. */
const messageUtil: () => typeof MessageUtil = once(() => require('jest-message-util'))

/** The real `jest-util`. */
const jestUtil: () => typeof JestUtil = once(() => require('jest-util'))

type AnyFunction = (...args: never[]) => unknown

/** The functions of `M`, by name. */
type FunctionKeys<M> = {
  [K in keyof M]: M[K] extends AnyFunction ? K : never
}[keyof M]

/** A stand-in for `real()[key]`: calling it calls the real function with the same arguments. */
function lazyFunction<M, K extends FunctionKeys<M>>(real: () => M, key: K): M[K] {
  const stand = (...args: unknown[]): unknown =>
    (real()[key] as (...a: unknown[]) => unknown)(...args)
  return stand as M[K]
}

/** As `lazyFunction`, and the real function's own properties (`.bold`) read through. */
function lazyChalk<K extends FunctionKeys<typeof MatcherUtils>>(key: K): (typeof MatcherUtils)[K] {
  const stand = lazyFunction(matcherUtils, key) as AnyFunction
  return new Proxy(stand, {
    get: (target, property, receiver) =>
      property in target
        ? Reflect.get(target, property, receiver)
        : Reflect.get(matcherUtils()[key], property),
    has: (target, property) => property in target || property in matcherUtils()[key],
  }) as (typeof MatcherUtils)[K]
}

const matcher = <K extends FunctionKeys<typeof MatcherUtils>>(key: K): (typeof MatcherUtils)[K] =>
  lazyFunction(matcherUtils, key)

/** @internal */
export const BOLD_WEIGHT: typeof MatcherUtils.BOLD_WEIGHT = lazyChalk('BOLD_WEIGHT')
/** @internal */
export const DIM_COLOR: typeof MatcherUtils.DIM_COLOR = lazyChalk('DIM_COLOR')
/** @internal */
export const EXPECTED_COLOR: typeof MatcherUtils.EXPECTED_COLOR = lazyChalk('EXPECTED_COLOR')
/** @internal */
export const INVERTED_COLOR: typeof MatcherUtils.INVERTED_COLOR = lazyChalk('INVERTED_COLOR')
/** @internal */
export const RECEIVED_COLOR: typeof MatcherUtils.RECEIVED_COLOR = lazyChalk('RECEIVED_COLOR')
/** @internal */
export const diff: typeof MatcherUtils.diff = matcher('diff')

/** What of `jest-diff`'s options the snapshot printer passes (the names are `jest-diff`'s own). */
interface SnapshotDiffOptions {
  readonly aAnnotation: string
  readonly bAnnotation: string
  readonly changeLineTrailingSpaceColor: (text: string) => string
  readonly commonLineTrailingSpaceColor: (text: string) => string
  readonly emptyFirstOrLastLinePlaceholder: string
  readonly expand: boolean
  readonly includeChangeCounts: boolean
}

/** The functions of `jest-diff` the snapshot printer calls. */
interface JestDiff {
  diffLinesUnified(a: string[], b: string[], options: SnapshotDiffOptions): string
  diffLinesUnified2(
    aLinesDisplay: string[],
    bLinesDisplay: string[],
    aLinesCompare: string[],
    bLinesCompare: string[],
    options: SnapshotDiffOptions,
  ): string
  diffStringsUnified(a: string, b: string, options: SnapshotDiffOptions): string
}

/**
 * The real `jest-diff`, loaded on first use from where `jest-matcher-utils` resolves it: the one
 * copy its own `diff` prints with, and no dependency of our own to name.
 * @internal
 */
export const jestDiff: () => JestDiff = once(() => {
  const path = jestDiffPath()
  realmAwareFrom(path)
  return require(path) as JestDiff
})

/** The Chalk `jest-matcher-utils` colours with (its path is resolved above), loaded on first use. */
const chalkOfMatcherUtilsInstance: () => {
  readonly reset: (text: string) => string
  readonly bgYellow: (text: string) => string
} = once(() => require(chalkOfMatcherUtils))

/**
 * `chalk.bgYellow` from the same Chalk, which `jest-snapshot` marks the trailing spaces of an
 * unchanged diff line with.
 * @internal
 */
export const BG_YELLOW = (text: string): string => chalkOfMatcherUtilsInstance().bgYellow(text)

/**
 * `chalk.reset`, from the Chalk `jest-matcher-utils` uses, so it has the colour level of
 * `RECEIVED_COLOR` (jest-circus's `formatNodeAssertErrors` wraps its plain text in it).
 * @internal
 */
export const RESET = (text: string): string => chalkOfMatcherUtilsInstance().reset(text)

// The three `ensure*` checks run on passing assertions (`toBeDefined`, `toBeTruthy`, `toBeGreaterThan`,
// `toHaveLength`, `toHaveBeenCalled`, `toHaveReturned`, and the `*Times` forms), so loading
// `jest-matcher-utils` for them would put it, and its Chalk, in every worker of nearly every suite
// (about 4 ms). Each stand-in repeats the condition under which jest-matcher-utils 30.5.2's own
// function throws, and calls the real one, with the same arguments, only then: it is the real one
// that builds the message, so every message stays byte-identical. `lazy-packages.test.ts` holds
// each condition against the package, in both directions.

/** `typeof value` is what `ensureActualIsNumber` and `ensureExpectedIsNumber` accept. */
const isNumeric = (value: unknown): boolean =>
  typeof value === 'number' || typeof value === 'bigint'

/**
 * Throws, through `jest-matcher-utils`, unless `expected` is a non-negative safe integer.
 * @internal
 */
export const ensureExpectedIsNonNegativeInteger: typeof MatcherUtils.ensureExpectedIsNonNegativeInteger =
  (expected, matcherName, options) => {
    if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0) {
      matcherUtils().ensureExpectedIsNonNegativeInteger(expected, matcherName, options)
    }
  }
/**
 * Throws, through `jest-matcher-utils`, when an expected argument was given.
 * @internal
 */
export const ensureNoExpected: typeof MatcherUtils.ensureNoExpected = (
  expected,
  matcherName,
  options,
) => {
  if (expected !== undefined) matcherUtils().ensureNoExpected(expected, matcherName, options)
}
/**
 * Throws, through `jest-matcher-utils`, unless both are a `number` or a `bigint`.
 * @internal
 */
export const ensureNumbers: typeof MatcherUtils.ensureNumbers = (
  actual,
  expected,
  matcherName,
  options,
) => {
  if (!isNumeric(actual) || !isNumeric(expected)) {
    matcherUtils().ensureNumbers(actual, expected, matcherName, options)
  }
}
/** @internal */
export const getLabelPrinter: typeof MatcherUtils.getLabelPrinter = matcher('getLabelPrinter')
/** @internal */
export const matcherErrorMessage: typeof MatcherUtils.matcherErrorMessage =
  matcher('matcherErrorMessage')
/** @internal */
export const matcherHint: typeof MatcherUtils.matcherHint = matcher('matcherHint')
/** @internal */
export const printDiffOrStringify: typeof MatcherUtils.printDiffOrStringify =
  matcher('printDiffOrStringify')
/** @internal */
export const printExpected: typeof MatcherUtils.printExpected = matcher('printExpected')
/** @internal */
export const printReceived: typeof MatcherUtils.printReceived = matcher('printReceived')
/** @internal */
export const printWithType: typeof MatcherUtils.printWithType = matcher('printWithType')
/** @internal */
export const stringify: typeof MatcherUtils.stringify = matcher('stringify')

/**
 * `jest-matcher-utils`' text for a failed `toContain` that wanted `toContainEqual`. A string,
 * so it can only be read, not called: read it where it is used, not at import.
 * @internal
 */
export function suggestToContainEqual(): string {
  return matcherUtils().SUGGEST_TO_CONTAIN_EQUAL
}

/** @internal */
export const formatExecError: typeof MessageUtil.formatExecError = lazyFunction(
  messageUtil,
  'formatExecError',
)
/** @internal */
export const formatStackTrace: typeof MessageUtil.formatStackTrace = lazyFunction(
  messageUtil,
  'formatStackTrace',
)
/** @internal */
export const separateMessageFromStack: typeof MessageUtil.separateMessageFromStack = lazyFunction(
  messageUtil,
  'separateMessageFromStack',
)

/** @internal */
export const pluralize: typeof JestUtil.pluralize = lazyFunction(jestUtil, 'pluralize')

/**
 * An object that reads through to `real()`, which runs on the first operation of any kind: its
 * keys, values and descriptors are the real object's, so a spread or `Object.keys` of it is the
 * real one's too. The target is an empty extensible object, so the proxy may report any keys.
 */
function readThrough<T extends object>(real: () => T): T {
  return new Proxy(Object.create(null) as T, {
    get: (_target, property) => Reflect.get(real(), property),
    set: (_target, property, value) => Reflect.set(real(), property, value),
    has: (_target, property) => Reflect.has(real(), property),
    deleteProperty: (_target, property) => Reflect.deleteProperty(real(), property),
    defineProperty: (_target, property, descriptor) =>
      Reflect.defineProperty(real(), property, descriptor),
    ownKeys: () => Reflect.ownKeys(real()),
    getOwnPropertyDescriptor: (_target, property) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(real(), property)
      // The target is extensible, so a property it lacks may only be reported as configurable.
      return descriptor === undefined ? undefined : { ...descriptor, configurable: true }
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(real()),
  })
}

/**
 * `import * as matcherUtils from 'jest-matcher-utils'`, for code that reads it by property
 * (`matcherUtils.matcherHint(…)`): the real package loads at the first read.
 * @internal
 */
export const matcherUtilsNamespace: typeof MatcherUtils = readThrough(matcherUtils)

/**
 * What `makeThrowingMatcher` gives matchers as `this.utils`: every export of
 * `jest-matcher-utils`, then `extra`, frozen when `freeze` is set. It reads through to that
 * object, so `jest-matcher-utils` loads when something first looks at it.
 * @internal
 */
export function lazyUtils<T extends object>(
  extra: T,
  freeze: boolean,
): Readonly<typeof MatcherUtils & T> {
  return readThrough(
    once(() => {
      // An ES module namespace lists its names in code-unit order, which `import * as` gave this object.
      const sorted = Object.entries(matcherUtils()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      const all = { ...Object.fromEntries(sorted), ...extra }
      return freeze ? Object.freeze(all) : all
    }),
  ) as Readonly<typeof MatcherUtils & T>
}
