// At the worker's `realm` tier each test file runs in a vm context of its own, as Jest's do, and Jest
// evaluates `expect`, jest-circus and jest-mock's injected globals inside that context: its
// `expect`, `test`, `describe` and the hooks are `instanceof Function` there, its `expect.not` and
// asymmetric matchers `instanceof Object` (`realm/expect-values`), and so are the asymmetric forms
// `expect.extend` adds (`realm/expect-extend-values`). Provino builds one set per worker, in the
// worker's realm. So, for each realm file before it runs, the injected functions (and the
// functions and plain objects hanging off them: `test.each`, `describe.only`, `expect.any`,
// `expect.not`, ...) take the file's `Function.prototype` or `Object.prototype`, and the vendored
// asymmetric matchers' base prototype takes its `Object.prototype`; what `expect.extend` adds while
// the file runs takes them as it is added. Done once per file and once per `extend` call, so an
// `expect` call costs nothing; the methods those prototypes lend are the same built-ins, so nothing
// behaves differently. A worker at any other tier never calls any of it.
//
// What a realm file re-rooted stays so until the next realm file re-roots it, which the file's
// context outlives anyway (the runtime holds its test functions until the next file). Those values
// are shared by every worker the dialect's runtime serves in one process (the vendored
// `AsymmetricMatcher` and `expect.any` are module-level), so a worker's boot puts them back on the
// worker's own prototypes (`rootInWorkerRealm`): an inline run of a `registry` project after a
// `realm` one sees its own `Object`, and holds no earlier file's context.
// `jest` is left alone: Jest's own `jest.fn()` is not `instanceof Function` in the file's context.
import { types } from 'node:util'
import { AsymmetricMatcher } from './vendor/jest-expect/asymmetricMatchers.ts'

/** The worker's own `Function.prototype`: what an injected function has until a realm file. */
const WORKER_FUNCTION_PROTOTYPE: object = Function.prototype
/** The worker's own `Object.prototype`: what `expect.not` and the matchers' base have until then. */
const WORKER_OBJECT_PROTOTYPE: object = Object.prototype

/**
 * What the last realm file re-rooted, so a worker's boot can put it back. The one module-level
 * value here: the dialect's runtime loads once per process, and what it re-roots is shared too.
 */
let rooted = new Set<object>()

/** Gives `value` the file realm's `Function.prototype`, or its `Object.prototype` for an object. */
function rootIn(value: object, global: typeof globalThis): void {
  const prototype: object =
    typeof value === 'function' ? global.Function.prototype : global.Object.prototype
  Object.setPrototypeOf(value, prototype)
  rooted.add(value)
}

/** Whether `value` still has one of the worker's own prototypes: what a realm file re-roots. */
function isWorkerRooted(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value)
  return typeof value === 'function'
    ? prototype === WORKER_FUNCTION_PROTOTYPE
    : prototype === WORKER_OBJECT_PROTOTYPE
}

/**
 * Every function, and every plain object, reachable from `roots` through own data properties
 * (`expect.not` holds functions too) that still has the worker's prototype. A proxy is neither
 * looked into nor taken: asking one for its prototype could run its handler (`this.utils` loads
 * jest-matcher-utils that way).
 */
function workerValues(roots: readonly unknown[]): readonly object[] {
  const found: object[] = []
  const seen = new Set<object>()
  const visit = (value: unknown): void => {
    if ((typeof value !== 'function' && typeof value !== 'object') || value === null) return
    if (seen.has(value) || types.isProxy(value)) return
    seen.add(value)
    // Only plain objects are walked: a class instance is someone's state, not part of the API.
    if (!isWorkerRooted(value)) return
    found.push(value)
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      // A getter is never run: it may build a value, or read the file running now.
      if ('value' in descriptor) visit(descriptor.value)
    }
  }
  for (const root of roots) visit(root)
  return found
}

/**
 * Puts what a realm file re-rooted back on the worker's own prototypes, and the asymmetric
 * matchers' base on the worker's `Object.prototype`: what `jestModuleScope` does as a worker boots,
 * whatever tier the worker before it in the process ran at.
 */
export function rootInWorkerRealm(): void {
  for (const value of rooted) {
    Object.setPrototypeOf(
      value,
      typeof value === 'function' ? WORKER_FUNCTION_PROTOTYPE : WORKER_OBJECT_PROTOTYPE,
    )
  }
  rooted = new Set()
  Object.setPrototypeOf(AsymmetricMatcher.prototype, WORKER_OBJECT_PROTOTYPE)
}

/** The values of `owner`'s own data properties, none for a value that is no object. */
function ownValues(owner: unknown): readonly unknown[] {
  if ((typeof owner !== 'function' && typeof owner !== 'object') || owner === null) return []
  return Object.values(Object.getOwnPropertyDescriptors(owner)).flatMap((descriptor) =>
    'value' in descriptor ? [descriptor.value] : [],
  )
}

/** Each `extend` `extendInRealm` made, and the `extend` it calls. */
const wrappedExtends = new WeakMap<object, object>()

/** What `rootInFileRealm` reads of `expect`: its `extend`, and the `not` it adds forms to. */
interface Extendable {
  extend?: unknown
  not?: unknown
}

/**
 * Makes `expect.extend` root what it adds in `global`: the asymmetric forms it puts on `expect` and
 * `expect.not`. Set for each realm file; the worker's restore of `expect` after the file (its
 * registry snapshot, taken at boot) puts the worker's own `extend` back. A failure keeps the stack
 * `expect.extend` gives it, starting at the caller.
 */
function extendInRealm(expect: Extendable, global: typeof globalThis): void {
  const descriptor = Object.getOwnPropertyDescriptor(expect, 'extend')
  const current: unknown = descriptor?.value
  // One left from an earlier realm file (where no restore put the worker's back) is replaced.
  const original: unknown =
    typeof current === 'function' ? (wrappedExtends.get(current) ?? current) : current
  if (descriptor === undefined || typeof original !== 'function') return
  const extend = function extend(this: unknown, ...args: unknown[]): unknown {
    let result: unknown
    try {
      result = Reflect.apply(original, this, args)
    } catch (error) {
      // `@provino/expect` starts a failure's stack above its own `extend`, which is this one's callee.
      if (typeof error === 'object' && error !== null) Error.captureStackTrace(error, extend)
      throw error
    }
    // `expect` and `not` are rooted already, so the walk starts at what they hold.
    for (const value of workerValues([...ownValues(expect), ...ownValues(expect.not)])) {
      rootIn(value, global)
    }
    return result
  }
  wrappedExtends.set(extend, original)
  Object.defineProperty(expect, 'extend', { ...descriptor, value: extend })
  rootIn(extend, global)
}

/**
 * What `jestModuleScope` gives `onFileRealm`: sets the injected globals' prototypes (not `jest`),
 * the asymmetric matchers' base and what `expect.extend` adds to the file's realm. The values are
 * read again for each realm file (the worker's restore after a file takes back what `extend` added,
 * and puts back the `expect.extend` this sets), from `globals()`.
 */
export function rootInFileRealm(
  globals: () => Readonly<Record<string, unknown>>,
): (global: typeof globalThis) => void {
  return (global) => {
    const injected = Object.entries(globals()).filter(([name]) => name !== 'jest')
    // Back on the worker's first: what an earlier file rooted in its realm is found again.
    rootInWorkerRealm()
    for (const value of workerValues(injected.map(([, value]) => value))) rootIn(value, global)
    Object.setPrototypeOf(AsymmetricMatcher.prototype, global.Object.prototype)
    const expect = injected.find(([name]) => name === 'expect')?.[1]
    if (typeof expect === 'function') extendInRealm(expect as Extendable, global)
  }
}

/** The environment a realm file runs on, as the worker's host tells `onFileRealm`. */
export interface FileRealmEnvironment {
  /** The environment's name: `node` for the built-in one a project's `testEnvironment: 'node'` names. */
  readonly name: string
  /** What its `setup` was given: for a Jest project, `{ projectConfig: { testEnvironmentOptions } }`. */
  readonly options: Readonly<Record<string, unknown>>
}

// jest-environment-node 30.5.2 `build/index.js` L181-L187 (`global`, `Buffer`, `ArrayBuffer`,
// `Uint8Array`, then `installCommonGlobals`' `process`) and jest-runner 30.5.2's `testWorker.js` L187
// (`console`): set after the options, so an option of one of these names is only a property's kind.
const SET_AFTER_OPTIONS: ReadonlySet<string> = new Set([
  'global',
  'Buffer',
  'ArrayBuffer',
  'Uint8Array',
  'process',
  'console',
])

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * jest-environment-node 30.5.2's constructor runs `Object.assign(this.context,
 * projectConfig.testEnvironmentOptions)` before anything else (`build/index.js` L110): each option is
 * an enumerable, writable, configurable property of the test's global, a Node global of that name
 * included (no lazy getter is put over it), and the names the constructor and the runner set later
 * keep that kind with their own value (`realm/node-environment-options`). Provino's built-in `node`
 * environment knows no Jest options, so for a realm file on it they are put on the file's global
 * here, before the worker installs the `globals` config over them, as `installCommonGlobals` does.
 * A docblock's environment, or a project's own class, runs through the adapter, whose class does it
 * itself. The values are the project's, as Jest's are one object per worker.
 */
export function assignEnvironmentOptions(
  global: typeof globalThis,
  environment: FileRealmEnvironment,
): void {
  if (environment.name !== 'node') return
  const projectConfig = environment.options.projectConfig
  const options = isRecord(projectConfig) ? projectConfig.testEnvironmentOptions : undefined
  if (!isRecord(options)) return
  for (const [key, option] of Object.entries(options)) {
    const value: unknown = SET_AFTER_OPTIONS.has(key) ? Reflect.get(global, key) : option
    Reflect.defineProperty(global, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    })
  }
}
