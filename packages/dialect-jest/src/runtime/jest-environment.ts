// T8.5: the adapter that runs a Jest environment class (`jest-environment-jsdom`,
// `jest-fixed-jsdom`, `@edge-runtime/jest-environment`, a project's own) as a Provino
// `Environment`. Decision D44: under the Jest dialect the project's own package is what runs, so
// the DOM is exactly the one Jest 30 would give. The class is constructed as jest-runtime does
// (`new Class({ globalConfig, projectConfig }, { console, docblockPragmas, testPath })`), set up,
// and its `global` populated onto the worker's own global (isolation `registry`), or, for the
// realm `context` (isolation `realm`), used as the file's own global in its vm context.
// `teardown` puts the worker's global back.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import worker from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from 'node:vm'
import {
  callerFileName,
  leakReport,
  linkWindowIdentity,
  linkWindowImpl,
  linkWindowRoots,
  linkWindowToJSON,
  type Populated,
  populateGlobal,
  snapshotProperties,
} from '@provino/env-shared'
import type {
  Environment,
  EnvironmentConditions,
  EnvironmentInstance,
  EnvironmentRequest,
  EnvironmentResolver,
  EnvironmentSetupContext,
  EnvironmentTeardownReport,
  JsonValue,
  Pragmas,
} from '@provino/types'
import { projectJestRequireResolve } from '../jest-require.ts'
import { type CircusConfig, createCircusMirror, type HandleTestEvent } from './circus-mirror.ts'
import { installWindowTimers } from './window-timers.ts'

/** This package's worker entry, resolved once (`RESOLVE_CALL` reads the literal call). */
const RUNTIME = import.meta.resolve('@provino/dialect-jest/internal/runtime')

/**
 * What the adapter is given (JSON, so it crosses to a worker): where the class is and the parts of
 * Jest's `projectConfig` an environment class reads.
 * @public
 */
export interface JestEnvironmentOptions {
  readonly [key: string]: JsonValue
  /** The environment package's entry, absolute (the project's own copy). */
  readonly module: string
  /** What Jest's `projectConfig` holds that an environment reads. */
  readonly projectConfig: { readonly [key: string]: JsonValue }
  /** What Jest's `globalConfig` holds that an environment or its `handleTestEvent` state reads. */
  readonly globalConfig?: { readonly [key: string]: JsonValue }
}

/** The surface of a Jest environment class instance the adapter uses. */
interface JestEnvironmentLike {
  readonly global: object
  setup(): Promise<void>
  teardown(): Promise<void>
  exportConditions?(): readonly string[]
  /** Jest 27+'s mandatory method: the vm context the test file runs in. */
  getVmContext?(): Context | null
  /** Jest's per-event hook: called with circus's event and state (T8.5). */
  handleTestEvent?: HandleTestEvent
}

/** A Jest environment class, as jest-runtime constructs it. @public */
export type JestEnvironmentClass = new (
  config: { readonly globalConfig: object; readonly projectConfig: object },
  context: {
    readonly console: Console
    readonly docblockPragmas: Pragmas
    readonly testPath: string
  },
) => JestEnvironmentLike

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Reads the class out of a loaded module as Jest's `interopRequireDefault` and `getTestEnvironment` do. */
function classOf(namespace: unknown, path: string): JestEnvironmentClass {
  let candidate: unknown = isRecord(namespace) ? namespace.default : namespace
  if (isRecord(candidate) && candidate.__esModule === true) {
    candidate = candidate.default ?? candidate.TestEnvironment
  }
  if (typeof candidate !== 'function' && isRecord(namespace)) candidate = namespace.TestEnvironment
  if (typeof candidate !== 'function') {
    throw new TypeError(
      `Test environment ${path} must export a class (as its default export, or as TestEnvironment).`,
    )
  }
  return candidate as JestEnvironmentClass
}

function optionsOf(value: unknown): JestEnvironmentOptions {
  if (
    !isRecord(value) ||
    typeof value.module !== 'string' ||
    !isRecord(value.projectConfig) ||
    Array.isArray(value.projectConfig) ||
    (value.globalConfig !== undefined &&
      (!isRecord(value.globalConfig) || Array.isArray(value.globalConfig)))
  ) {
    throw new TypeError('The Jest environment adapter needs { module, projectConfig } as options.')
  }
  return value as JestEnvironmentOptions
}

/** The parts of Jest's `globalConfig` the circus state mirrors, read as they are given (JSON). */
function circusConfigOf(globalConfig: object): CircusConfig {
  const read = globalConfig as Record<string, unknown>
  const number = (key: string): { [k: string]: number } =>
    typeof read[key] === 'number' ? { [key]: read[key] as number } : {}
  const flag = (key: string): { [k: string]: boolean } =>
    typeof read[key] === 'boolean' ? { [key]: read[key] as boolean } : {}
  return {
    ...flag('testLocationInResults'),
    ...flag('expand'),
    ...flag('randomize'),
    ...number('maxConcurrency'),
    ...number('seed'),
    ...number('testTimeout'),
  }
}

/** The canceller of a file that is not a window's: nothing was noted. */
const noTimers = (): readonly string[] => []

/**
 * Node's fetch API, which the worker's global has. Jest's jsdom window has no `fetch`, `Request` or
 * `Response` (its `Headers` is jsdom's own; `env/jsdom-no-fetch`), and in Jest a window file's
 * global is the window, so a package that looks for `fetch` as it loads there finds none and makes
 * no request (`@iconify/react` loads its icons over the network when it finds one). Here the window
 * is populated onto the worker's global, so each of these the window lacks is taken off for the
 * file and put back by the snapshot's restore. A key the window has (jsdom's `Headers`, or the
 * fetch jest-fixed-jsdom puts there) is the window's, populated or Node's own, and stays.
 */
const NODE_FETCH_GLOBALS: readonly string[] = ['fetch', 'Request', 'Response', 'Headers']

/**
 * The globals Node's own code reads by name that the window's must not replace for it. In Jest the
 * test runs inside the window and Node's built-ins read the real global; here the window is
 * populated onto that global. Node's bundled undici reads `File` by name as it runs (`FormData`'s
 * `makeEntry` and the multipart parser of `Response.formData()` construct one), and an environment
 * that hands the window Node's `Blob` and `FormData` but keeps jsdom's `File` (one that respects
 * Node's globals) made those entries jsdom's `File`, no instance of Node's `Blob`, and the multipart
 * parser's own check threw (`env/jsdom-node-blob-form-data`). A window file takes the window's
 * `AbortController` and `AbortSignal` (`WINDOW_OWN_GLOBALS`), and undici makes a `Request`'s
 * signal with the global `AbortController` and checks a signal against Node's `AbortSignal`: with
 * Node's `Request` on the window, its signal was jsdom's, and another `Request` or `fetch` given it
 * threw (`env/jsdom-node-fetch-abort-signal`). undici reads other names the same way
 * (`DOMException`, `Event`, `URL`, `Blob`, `ReadableStream`); they are not listed until a
 * recording shows one going wrong, since each listed key costs a stack frame per read by anyone
 * while a window replaces it.
 */
const NODE_INTERNAL_GLOBALS: readonly string[] = ['File', 'AbortController', 'AbortSignal']

/**
 * Globals the worker has that a window file takes from the window. The window's own names a global
 * already holds are not copied unless listed, and Node's `AbortController` and `AbortSignal` keep
 * their listeners under enumerable symbol keys, so `toEqual` tells a request's signal with a
 * listener from a fresh one where jsdom's are equal (`env/jsdom-abort-signal`). In Jest the window
 * is the test's global and these are its own. The window's `URL`, `URLSearchParams` and `Headers`
 * are its own in Jest too (the same recording) and are not listed until a test needs them.
 */
const WINDOW_OWN_GLOBALS: readonly string[] = ['AbortController', 'AbortSignal']

/** Takes each of Node's fetch globals the window lacks off the worker's global, for the file. */
function hideNodeFetch(window: object): void {
  for (const key of NODE_FETCH_GLOBALS) {
    if (!(key in window)) Reflect.deleteProperty(globalThis, key)
  }
}

/**
 * Node's scheduling globals, which Jest's jsdom window does not have (`setImmediate`,
 * `clearImmediate`, `MessageChannel`: `env/jsdom-timer-globals`). A package that picks its
 * scheduler as it loads (React's scheduler tests `typeof setImmediate` and then
 * `typeof MessageChannel`) must find none, as it does in Jest, and fall back to `setTimeout`.
 */
const NODE_SCHEDULING_GLOBALS: readonly string[] = [
  'setImmediate',
  'clearImmediate',
  'MessageChannel',
]

/** Node's module cache, where the DOM package an environment loaded is found by its class. */
const MODULE_CACHE: NodeJS.Dict<NodeJS.Module> = createRequire(import.meta.url).cache

/** Each `JSDOM` class's package root, with a trailing separator (`null`: not found), found once. */
const domRoots = new WeakMap<object, string | null>()

/**
 * The root of the DOM package the environment actually loaded: the module whose `JSDOM` export is
 * the class of the environment's `dom` (jest-environment-jsdom's, and every class built on it),
 * and the nearest directory above it with a `package.json`. Read from Node's module cache, so it
 * holds wherever the package is (pnpm's store, Yarn PnP's archives, a renamed or vendored copy).
 * `undefined` for an environment with no `dom` of that shape.
 */
function domRootOf(environment: object): string | undefined {
  const dom = ownValue(environment, 'dom')
  if (typeof dom !== 'object' || dom === null) return undefined
  const domClass: unknown = dom.constructor
  if (typeof domClass !== 'function') return undefined
  let root = domRoots.get(domClass)
  if (root === undefined) {
    root = moduleRootExporting(domClass)
    domRoots.set(domClass, root)
  }
  return root ?? undefined
}

/** An own data property's value, read without running a getter. */
function ownValue(target: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(target, key)?.value
}

function moduleRootExporting(domClass: unknown): string | null {
  for (const [file, module] of Object.entries(MODULE_CACHE)) {
    const exported: unknown = module?.exports
    if (typeof exported !== 'object' || exported === null) continue
    if (ownValue(exported, 'JSDOM') === domClass) return packageRootOf(file)
  }
  return null
}

function packageRootOf(file: string): string | null {
  let directory = dirname(file)
  for (;;) {
    if (existsSync(join(directory, 'package.json'))) return directory + sep
    const parent = dirname(directory)
    if (parent === directory) return null
    directory = parent
  }
}

/** Whether a frame's file (a path, or a `file:` URL for an ES module) is under `root`. */
function isUnder(file: string | undefined, root: string): boolean {
  if (file === undefined) return false
  return (file.startsWith('file:') ? fileURLToPath(file) : file).startsWith(root)
}

/**
 * Hides Node's scheduling globals from the file's code, as Jest's window has none, and keeps them
 * for the DOM package's own code, which in Jest runs in Node's realm and reads Node's global (jsdom
 * 26's XMLHttpRequest ends a request from a `setImmediate`). Each is an accessor that asks who
 * read it: the one frame above the getter (`callerFileName`), so a test's callback jsdom calls (an
 * event listener, a FileReader's `onload`, a `requestAnimationFrame` callback) is the test's and
 * finds none. An assignment (a polyfill, a `jest.fn()`) is the test's, as on Jest's window: the
 * test's code reads it from then on and the DOM package keeps Node's. The value kept is the one the
 * global holds now, after `installWindowTimers`, so the DOM package's timers are the tracked
 * wrappers. With no DOM root found every reader gets the test's view. The snapshot's restore puts
 * the descriptors back. Each read costs one frame capture (about 1 µs, `local`).
 */
function hideNodeScheduling(window: object, domRoot: string | undefined): void {
  for (const key of NODE_SCHEDULING_GLOBALS) {
    if (key in window) continue
    const real: unknown = Reflect.get(globalThis, key)
    if (real === undefined) continue
    // What the file's code assigned: none, as on Jest's window, until it assigns one.
    let assigned: unknown
    const get = (): unknown =>
      domRoot !== undefined && isUnder(callerFileName(get), domRoot) ? real : assigned
    Reflect.defineProperty(globalThis, key, {
      configurable: true,
      enumerable: false,
      get,
      set(value: unknown) {
        assigned = value
      },
    })
  }
}

/**
 * The circus events after which a key the handler gave the class's global is looked for: each comes
 * just before code of the file runs (a describe body, a hook, a test), so the code finds any key a
 * handler call before it added. Listing every key of a window costs about 50 µs, so not after
 * every event.
 */
const CARRY_EVENTS: ReadonlySet<string> = new Set([
  'setup',
  'start_describe_definition',
  'hook_start',
  'test_fn_start',
])

/**
 * Forwards to `from` each own key it gained since this was called, on `to` as an accessor that
 * reads and writes `from`'s, unless `to` has the key already: in Jest the two globals are one, so
 * a value the handler changes later is the one the test reads. Keys are told apart by identity, so a
 * key deleted and another added in one call are both seen; a carried key `from` loses is deleted
 * from `to`. The snapshot's restore deletes the accessors with the file's other additions.
 */
function carryNewKeys(from: object, to: object): () => void {
  if (from === to) return () => undefined
  const known = new Set<PropertyKey>(Reflect.ownKeys(from))
  const carried = new Map<PropertyKey, () => unknown>()
  return () => {
    const keys = Reflect.ownKeys(from)
    if (carried.size > 0) {
      const present = new Set<PropertyKey>(keys)
      for (const [key, get] of carried) {
        if (present.has(key)) continue
        carried.delete(key)
        known.delete(key)
        if (Reflect.getOwnPropertyDescriptor(to, key)?.get === get) Reflect.deleteProperty(to, key)
      }
    }
    for (const key of keys) {
      if (known.has(key)) continue
      known.add(key)
      if (Object.hasOwn(to, key)) continue
      const get = (): unknown => Reflect.get(from, key)
      const descriptor = Reflect.getOwnPropertyDescriptor(from, key)
      const defined = Reflect.defineProperty(to, key, {
        configurable: true,
        enumerable: descriptor?.enumerable ?? true,
        get,
        set(value: unknown) {
          Reflect.set(from, key, value)
        },
      })
      if (defined) carried.set(key, get)
    }
  }
}

/**
 * Whether a class's global is a window itself: its `window` is the global, as on
 * jest-environment-jsdom's (29 and 30: the global is jsdom's window) and happy-dom's. A Node
 * global that holds a window or only a `document` as a property (`this.global.window =
 * dom.window`) is not one: in Jest the test runs inside that Node global, so its `window` stays
 * jsdom's own (`env/node-global-window-property`).
 */
function isOwnWindow(global: object): boolean {
  return Reflect.get(global, 'window') === global
}

type SetupContext = EnvironmentSetupContext<{ readonly [key: string]: JsonValue }>

/** The class's instance for one file, built as jest-runtime builds it. */
function constructEnvironment(
  EnvironmentClass: JestEnvironmentClass,
  context: SetupContext,
  projectConfig: object,
  globalConfig: object,
): JestEnvironmentLike {
  return new EnvironmentClass(
    { globalConfig, projectConfig },
    { console: context.console, docblockPragmas: context.pragmas, testPath: context.testPath },
  )
}

/**
 * The instance's circus hooks when the class has a `handleTestEvent` (jest-circus adds the handler
 * once the environment is set up): the circus mirror over it (`circus-mirror.ts`), with
 * `afterEvent` called after the handler for each event. None for a class without one.
 */
function testEventHooks(
  environment: JestEnvironmentLike,
  globalConfig: object,
  afterEvent?: (event: { readonly name: string }) => void,
): Pick<EnvironmentInstance, 'onTestEvent' | 'registrationTarget'> {
  if (typeof environment.handleTestEvent !== 'function') return {}
  const listener = createCircusMirror((event, state) => {
    const result = environment.handleTestEvent?.(event, state)
    afterEvent?.(event as { readonly name: string })
    return result
  }, circusConfigOf(globalConfig))
  return { onTestEvent: listener, registrationTarget: listener.registrationTarget }
}

/** Tears down a class whose setup threw: the setup's error is the one the file fails with. */
async function tearDownAfterFailedSetup(environment: JestEnvironmentLike): Promise<void> {
  try {
    await environment.teardown()
  } catch {
    // The setup's error stands.
  }
}

/**
 * The `realm` tier: the class's own vm context is the file's, as jest-runner 30.5.2 runs a file in
 * `environment.getVmContext()` (`build/testWorker.js` L182-L187, `runTest`). Nothing is populated
 * onto the worker's global and nothing is restored: no `populateGlobal`, window linking, hidden
 * Node scheduling or fetch, carried keys or window-timer tracking (a window's `close()` cancels
 * its own timers, as in Jest). The class's `teardown` ends the context.
 */
// Recorded: `realm/no-vm-context` (a class run through this path, held by `provino`'s
// `jest-realm.test.ts`); the classes' own globals are theirs.
async function setUpJestRealm(
  context: SetupContext,
  EnvironmentClass: JestEnvironmentClass,
  projectConfig: object,
  globalConfig: object,
): Promise<EnvironmentInstance> {
  const environment = constructEnvironment(EnvironmentClass, context, projectConfig, globalConfig)
  let vmContext: Context | null
  try {
    if (typeof environment.getVmContext !== 'function') {
      // jest-runner 30.5.2's `testWorker.js` L182-L183 prints this, naming the environment's
      // module (`config.testEnvironment`), and exits the worker with 1; here the file fails with
      // the text.
      const named: unknown = Reflect.get(projectConfig, 'testEnvironment')
      throw new Error(
        `Test environment found at "${typeof named === 'string' ? named : context.testPath}" does not export a "getVmContext" method, which is mandatory from Jest 27. This method is a replacement for "runScript".`,
      )
    }
    // `setGlobal(environment.global, 'console', testConsole, 'retain')` (L187), before `setup()`
    // (L241): a class that logs through `this.global.console` as it sets up writes to the file's.
    Reflect.set(environment.global, 'console', context.console)
    await environment.setup()
    vmContext = environment.getVmContext()
    if (vmContext === null) throw new Error('The test environment has no vm context after setup.')
  } catch (error) {
    await tearDownAfterFailedSetup(environment)
    throw error
  }
  // The classes install jest-util's per-file `process` themselves (`installCommonGlobals`); a
  // policy of `shared` puts the worker's own there.
  if (context.processObject !== 'per-file') Reflect.set(environment.global, 'process', worker)
  return {
    global: environment.global as typeof globalThis,
    context: vmContext,
    ...testEventHooks(environment, globalConfig),
    async teardown(): Promise<undefined> {
      await environment.teardown()
      return undefined
    },
  }
}

async function setUpJest(
  context: SetupContext,
  EnvironmentClass: JestEnvironmentClass,
  projectConfig: object,
  globalConfig: object = {},
): Promise<EnvironmentInstance> {
  if (context.realm === 'context') {
    return setUpJestRealm(context, EnvironmentClass, projectConfig, globalConfig)
  }
  // Before the snapshot, so its restore keeps them: they are the worker's (`window-timers.ts`).
  const timers = installWindowTimers()
  // Jest's fresh vm context per file makes a restore unnecessary there; the worker's own global is
  // shared by every file, so it is put back as `nodeEnvironment` does (D71): descriptor-exact, with
  // the closure-backed accessors (`process`, `performance`) wrapped so an assignment is undone too.
  const snapshot = snapshotProperties(globalThis)
  const environment = constructEnvironment(EnvironmentClass, context, projectConfig, globalConfig)
  let populated: Populated | undefined
  // A window file's own timers die with its window (`window-timers.ts`); a Node environment's
  // outlive the file, as Node's do in Jest.
  let closeTimers = noTimers
  try {
    await environment.setup()
    // Only a window stands in for the global: a Node or edge environment's code must not see one.
    // Read after `setup()`, which may be where a class puts its `document`.
    const isWindow = isOwnWindow(environment.global)
    if (isWindow) closeTimers = timers.track()
    // A window's methods (`dispatchEvent`, `addEventListener` and the rest of `EventTarget`'s) check
    // their receiver: read off the worker's global they would run with the wrong `this`, so they
    // are bound to the window, as `@provino/env-jsdom` does. In Jest the test runs inside the window.
    populated = populateGlobal(globalThis, environment.global, {
      selfReferences: isWindow,
      bindFunctions: isWindow,
      keepStatics: true,
      // The window's `window`, `self`, `top` and `parent` are getters (jsdom's Window.js), so a test
      // can spy on one (`env/window-self-references`).
      selfReferenceAccessors: true,
      // In Jest a Node built-in reads the real global, not the window: Node's `FormData` and
      // `Response.formData()` make their files with the global `File`, and Node's `Request` its
      // signal with the global `AbortController`, Node's there (`env/jsdom-node-blob-form-data`,
      // `env/jsdom-node-fetch-abort-signal`).
      nodeInternalKeys: NODE_INTERNAL_GLOBALS,
      ...(isWindow
        ? { additionalKeys: WINDOW_OWN_GLOBALS.filter((key) => key in environment.global) }
        : {}),
      // jsdom's `event` and the window's other replaceable getters stay live once a test puts back
      // a descriptor it saved before assigning (`env/jsdom-window-event-restore`).
      replaceableAccessors: isWindow,
      // In Jest the test runs inside a Node class's own global, so it sees that global's names and
      // nothing more: its own value of a name on the vendored window list (`navigator`, `Event`),
      // none of the listed names it lacks, and a `window` it holds as a property is that value, not
      // the global (`env/node-global-window-property`, `env/node-class-own-globals`).
      ownKeysOnly: !isWindow,
    })
    if (isWindow) {
      hideNodeFetch(environment.global)
      hideNodeScheduling(environment.global, domRootOf(environment))
    }
    // In Jest the test runs inside the window, so a jsdom node is an instance of its `Object` and
    // a `DOMException` of its `Error`: the window's roots are re-linked to the worker's
    // (`orchestrator.windowIntrinsics`, `env/realm-instanceof`, `env/realm-domexception`).
    if (isWindow && context.windowIntrinsics === 'worker') {
      linkWindowRoots(globalThis, environment.global)
      linkWindowToJSON(globalThis, environment.global)
      // jsdom takes the global for its window as a UI event's `view` (`env/jsdom-event-view`).
      linkWindowImpl(globalThis, environment.global)
      // Jest's global is jsdom's Window, so `globalThis.constructor` and its tag are the window's:
      // pretty-format prints it as `[Window]` and a deep copy recognises it
      // (`env/jsdom-global-identity`). The restore deletes both.
      linkWindowIdentity(globalThis, environment.global)
    }
    // Jest's environments give each file a copy of `process` (jest-util's `installCommonGlobals`),
    // which `populateGlobal` doesn't carry over: the worker already has a `process`. Through the
    // snapshot's wrapped setter, so teardown puts the worker's back.
    const fileProcess = (environment.global as { readonly process?: unknown }).process
    if (
      context.processObject === 'per-file' &&
      typeof fileProcess === 'object' &&
      fileProcess !== null
    ) {
      globalThis.process = fileProcess as NodeJS.Process
    }
  } catch (error) {
    // Jest tears the environment down even when its setup threw: its window, timers and
    // half-defined accessors must not outlive the failed file.
    closeTimers()
    await tearDownAfterFailedSetup(environment)
    snapshot.restore()
    throw error
  }
  // jest-circus adds the handler once the environment is set up, if the class has one. A key the
  // handler adds to the class's global (its `state`, kept for the file's helpers) is on the test's
  // global in Jest, where the two are one: before the file's code runs, any such key is forwarded.
  const carryKeys = carryNewKeys(environment.global, globalThis)
  return {
    global: globalThis,
    // The populated accessors say when they are read, so the worker's probe redefines none (D127).
    ...(populated === undefined ? {} : { globalReads: populated }),
    ...testEventHooks(environment, globalConfig, (event) => {
      if (CARRY_EVENTS.has(event.name)) carryKeys()
    }),
    async teardown(): Promise<EnvironmentTeardownReport | undefined> {
      let failure: { readonly error: unknown } | undefined
      // First, as `window.close()` stops the window's timers first in Jest (`window-timers.ts`).
      const perFileModules = closeTimers()
      try {
        await environment.teardown()
      } catch (error) {
        failure = { error }
      }
      // Whatever the class threw, the global goes back: the next file's baseline would otherwise
      // hold this one's accessors. Anything the class or the test left that differs from the
      // snapshot is put right too, the populated keys included (the snapshot alone does it; a
      // populated key the test made non-configurable is reported, not thrown on); a key that can't
      // be restored is a warning (D22).
      const leaked = snapshot.restore()
      if (failure !== undefined) throw failure.error
      const report = leakReport(leaked)
      if (perFileModules.length === 0) return report
      return { leakedGlobals: report?.leakedGlobals ?? [], perFileModules }
    },
  }
}

/**
 * Runs the Jest environment class a project names (by path, in `options`): `prepare` imports the
 * class once per worker, through the project's transform as Jest loads it (a class from a package
 * loads as it is); `setup` builds one instance per file.
 * @public
 */
export const jestEnvironment: Environment<'jest-environment', JestEnvironmentOptions> = {
  name: 'jest-environment',
  realms: ['worker', 'context'],
  async prepare(options, context) {
    const { module } = optionsOf(options)
    // The timer wrappers, for a worker the Jest dialect did not boot (`window-timers.ts`).
    installWindowTimers()
    // jest-runtime's `requireAndTranspileModule` (runTest.ts): the class and the project files it
    // requires go through the project's transform. Without a worker's context, a plain import.
    const namespace =
      context === undefined
        ? await import(pathToFileURL(module).href)
        : await context.importProjectModule(module)
    return classOf(namespace, module)
  },
  setup(context, prepared) {
    const options = optionsOf(context.options)
    return setUpJest(
      context,
      prepared as JestEnvironmentClass,
      options.projectConfig,
      options.globalConfig,
    )
  },
}

/**
 * An `Environment` over a Jest environment class you already hold (T8.5): for code that builds an
 * environment itself rather than naming a package. `projectConfig` is what the class reads.
 * @public
 */
export function fromJestEnvironment(
  EnvironmentClass: JestEnvironmentClass,
  projectConfig: object = {},
  globalConfig: object = {},
): Environment<'jest-environment', { readonly [key: string]: JsonValue }> {
  return {
    name: 'jest-environment',
    realms: ['worker', 'context'],
    // The timer wrappers, for a worker the Jest dialect did not boot (`window-timers.ts`).
    prepare: () => {
      installWindowTimers()
    },
    setup: (context) => setUpJest(context, EnvironmentClass, projectConfig, globalConfig),
  }
}

/** `customExportConditions` from `testEnvironmentOptions`, as the classes read it (an array of strings). */
function customConditions(options: EnvironmentRequest['options']): readonly string[] | undefined {
  const config = options?.projectConfig
  const own = isRecord(config) ? config.testEnvironmentOptions : undefined
  const custom = isRecord(own) ? own.customExportConditions : undefined
  return Array.isArray(custom) && custom.every((item): item is string => typeof item === 'string')
    ? custom
    : undefined
}

/**
 * The resolver export conditions of a Jest environment (`orchestrator.environmentConditions`),
 * which jest-runtime reads from the class's `exportConditions()`: the option
 * `customExportConditions` when the project gives it (`['']` for react-hook-form's, which names no
 * condition), else the default of the package Jest ships: `['browser']` for the jsdom family,
 * `['node', 'node-addons']` for `jest-environment-node`, `['edge', 'edge-light']` for the edge
 * runtime. A class this doesn't know has none, as jest-runtime's `?.() ?? []`; `node` is always
 * added (see below).
 * @public
 */
export const jestEnvironmentConditions: EnvironmentConditions = (env) => {
  const own = environmentOwnConditions(env)
  // jest-resolve resolves `exports` through resolve.exports, which adds `node` itself (recorded:
  // `env/conditions-custom`, where `['']` still picks the `node` variant).
  return own.includes('node') ? own : [...own, 'node']
}

function environmentOwnConditions(env: EnvironmentRequest): readonly string[] {
  const custom = customConditions(env.options)
  if (custom !== undefined) return custom
  const where = env.name
  if (where === 'node' || /jest-environment-node/.test(where)) return ['node', 'node-addons']
  if (/jsdom/.test(where)) return ['browser']
  if (/@edge-runtime[\\/]jest-environment/.test(where)) return ['edge', 'edge-light']
  return env.conditions ?? []
}

function tryResolve(from: NodeRequire, name: string): string | undefined {
  try {
    return from.resolve(name)
  } catch {
    return undefined
  }
}

/** Jest's `resolveWithPrefix` message for an environment that can't be found. */
function notFound(name: string): Error {
  return new Error(
    `Test environment ${name} cannot be found. Make sure the testEnvironment configuration option points to an existing node module.`,
  )
}

/**
 * The environment a test file's docblock names (`@jest-environment`), resolved as jest-runner's
 * `resolveTestEnvironment` does it for a project: from the project's root, `jsdom` and `node` as
 * their `jest-environment-*` packages, a name as a path or package, then with the
 * `jest-environment-` prefix. The options pragma is merged over the project's
 * `testEnvironmentOptions`. Every environment runs through the adapter (D44).
 * @public
 */
export const jestEnvironmentFor: EnvironmentResolver = (request) => {
  const alias =
    request.name === 'jsdom'
      ? 'jest-environment-jsdom'
      : request.name === 'node'
        ? 'jest-environment-node'
        : request.name
  const candidates = [alias, `jest-environment-${request.name}`]
  // From the project's root first. `jest-environment-node` and `-jsdom` belong to Jest's own
  // install, which pnpm doesn't hoist, so then from jest-config's place, as its `requireResolve` does.
  const fromRoot = createRequire(join(request.rootDir, '__provino_environment__.js'))
  const fromJest = projectJestRequireResolve(request.rootDir)
  let found: string | undefined
  for (const resolveFrom of [(name: string) => tryResolve(fromRoot, name), fromJest]) {
    for (const candidate of candidates) {
      found = resolveFrom(candidate)
      if (found !== undefined) break
    }
    if (found !== undefined) break
  }
  if (found === undefined) throw notFound(request.name)
  const base = request.base.options
  const baseConfig = isRecord(base.projectConfig) ? base.projectConfig : {}
  const baseOptions = isRecord(baseConfig.testEnvironmentOptions)
    ? baseConfig.testEnvironmentOptions
    : {}
  const docblock = isRecord(request.options) ? request.options : {}
  return {
    module: RUNTIME,
    export: 'jestEnvironment',
    options: {
      module: found,
      ...(isRecord(base.globalConfig) ? { globalConfig: base.globalConfig as JsonValue } : {}),
      projectConfig: {
        rootDir: request.rootDir,
        cwd: request.rootDir,
        ...baseConfig,
        testEnvironment: found,
        testEnvironmentOptions: { ...baseOptions, ...docblock } as JsonValue,
      } as JsonValue,
    },
  }
}
