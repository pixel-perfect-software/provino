// T8.5: the adapter that runs a Jest environment class (`jest-environment-jsdom`,
// `jest-fixed-jsdom`, `@edge-runtime/jest-environment`, a project's own) as a Provino
// `Environment`. Decision D44: under the Jest dialect the project's own package is what runs, so
// the DOM is exactly the one Jest 30 would give. The class is constructed as jest-runtime does
// (`new Class({ globalConfig, projectConfig }, { console, docblockPragmas, testPath })`), set up,
// and its vm context is the file's (the realm `context`, isolation `realm`), as jest-runner runs a
// file in `getVmContext()`. A class is never populated onto the worker's own global: it lists no
// `worker` realm, so config refuses a project naming one at `none` or `registry`
// (`CONFIG_UNSUPPORTED`), and the worker a file a docblock points at one there
// (`ORCH_BAD_ENVIRONMENT`).
import { createRequire } from 'node:module'
import { join } from 'node:path'
import worker from 'node:process'
import { pathToFileURL } from 'node:url'
import type { Context } from 'node:vm'
import type {
  Environment,
  EnvironmentConditions,
  EnvironmentInstance,
  EnvironmentRequest,
  EnvironmentResolver,
  EnvironmentSetupContext,
  JsonValue,
  Pragmas,
} from '@provino/types'
import { projectJestRequireResolve } from '../jest-require.ts'
import { type CircusConfig, createCircusMirror, type HandleTestEvent } from './circus-mirror.ts'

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
 * once the environment is set up): the circus mirror over it (`circus-mirror.ts`). None for a
 * class without one.
 */
function testEventHooks(
  environment: JestEnvironmentLike,
  globalConfig: object,
): Pick<EnvironmentInstance, 'onTestEvent' | 'registrationTarget'> {
  if (typeof environment.handleTestEvent !== 'function') return {}
  const listener = createCircusMirror(
    (event, state) => environment.handleTestEvent?.(event, state),
    circusConfigOf(globalConfig),
  )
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
 * `environment.getVmContext()` (`build/testWorker.js` L182-L187, `runTest`). Nothing is put on
 * the worker's global and nothing is restored: a window's `close()` cancels its own timers, as in
 * Jest, and the class's `teardown` ends the context.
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

/**
 * A Jest environment class set up anywhere but the realm `context`: it runs a file only in a vm
 * context of its own (the isolation tier `realm`). The worker refuses it before `setup` (it lists
 * no `worker` realm), so this is for a caller of `fromJestEnvironment` that sets one up itself.
 */
class JestEnvironmentRealmError extends Error {
  readonly code = 'JEST_ENVIRONMENT_NEEDS_REALM'
  constructor() {
    super(
      "A Jest environment class runs a test file only in a vm context of its own: set it up for the realm 'context' (the isolation tier 'realm').",
    )
    this.name = 'JestEnvironmentRealmError'
  }
}

function setUpJest(
  context: SetupContext,
  EnvironmentClass: JestEnvironmentClass,
  projectConfig: object,
  globalConfig: object = {},
): Promise<EnvironmentInstance> {
  if (context.realm !== 'context') return Promise.reject(new JestEnvironmentRealmError())
  return setUpJestRealm(context, EnvironmentClass, projectConfig, globalConfig)
}

/**
 * Runs the Jest environment class a project names (by path, in `options`): `prepare` imports the
 * class once per worker, through the project's transform as Jest loads it (a class from a package
 * loads as it is); `setup` builds one instance per file.
 * @public
 */
export const jestEnvironment: Environment<'jest-environment', JestEnvironmentOptions> = {
  name: 'jest-environment',
  realms: ['context'],
  async prepare(options, context) {
    const { module } = optionsOf(options)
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
    realms: ['context'],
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
