// Loading the test environment by ref (the worker may not import an environment package), and
// checking what comes back before anything is set up with it.
import { isAbsolute, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CoordinatorLoader } from '@provino/loader'
import type {
  Environment,
  EnvironmentInstance,
  EnvironmentPrepareContext,
  EnvironmentRealm,
  EnvironmentRef,
  EnvironmentSetupContext,
} from '@provino/types'
import { WorkerError } from '../../errors.ts'
import { isRecord } from './guards.ts'

type EnvironmentOptions = EnvironmentRef['options']

/**
 * A loaded environment and what its `prepare` returned.
 * @internal
 */
export interface PreparedEnvironment {
  readonly environment: Environment<string, EnvironmentOptions>
  readonly options: EnvironmentOptions
  /** What `prepare(options)` returned: the second argument of every `setup`. */
  readonly prepared: unknown
  /** The realm it was imported and prepared for, which every `setup` is given. */
  readonly realm: EnvironmentRealm
}

/**
 * An environment that doesn't support the realm the worker's isolation tier needs. Kept apart from
 * the other `ORCH_BAD_ENVIRONMENT` failures so a docblock's error can say which tier refused it.
 * @internal
 */
export class EnvironmentRealmError extends WorkerError {
  /** What is wrong, to follow "the environment <ref>": the realms it supports and the one needed. */
  readonly problem: string

  constructor(message: string, problem: string) {
    super('ORCH_BAD_ENVIRONMENT', message)
    this.problem = problem
  }
}

/**
 * The error for a file whose docblock asks for an environment that failed to load or run: the
 * file, and for a realm mismatch the name it asked for and the tier it runs at. Any other failure
 * keeps its own message, with the file in front. The original error is always the `cause`.
 * @internal
 */
export function docblockEnvironmentError(
  file: string,
  name: string,
  tier: string,
  error: WorkerError,
): WorkerError {
  const message =
    error instanceof EnvironmentRealmError
      ? `${file} asks for the environment "${name}" in its docblock, which can't run at the isolation tier '${tier}': it ${error.problem}`
      : `${file}: ${error.message}`
  return new WorkerError('ORCH_BAD_ENVIRONMENT', message, { cause: error })
}

function bad(ref: EnvironmentRef, problem: string, options?: ErrorOptions): WorkerError {
  return new WorkerError(
    'ORCH_BAD_ENVIRONMENT',
    `The environment ${ref.module}#${ref.export} ${problem}`,
    options,
  )
}

function isEnvironment(value: unknown): value is Environment<string, EnvironmentOptions> {
  if (!isRecord(value)) return false
  const { name, realms, setup, prepare } = value
  return (
    typeof name === 'string' &&
    Array.isArray(realms) &&
    typeof setup === 'function' &&
    (prepare === undefined || typeof prepare === 'function')
  )
}

/**
 * Imports the module `ref` names and reads its export. The export must be an `Environment` whose
 * `realms` include `realm`: `'worker'` for the `none` and `registry` tiers, `'context'` for the
 * `realm` tier. Throws `ORCH_BAD_ENVIRONMENT` otherwise, naming both.
 * @internal
 */
export async function importEnvironment(
  ref: EnvironmentRef,
  realm: EnvironmentRealm,
): Promise<Environment<string, EnvironmentOptions>> {
  let namespace: Readonly<Record<string, unknown>>
  try {
    namespace = await import(isAbsolute(ref.module) ? pathToFileURL(ref.module).href : ref.module)
  } catch (cause) {
    throw bad(ref, "can't be imported", { cause })
  }
  const environment = namespace[ref.export]
  if (!isEnvironment(environment)) {
    throw bad(
      ref,
      'is not an environment: it needs a name, a realms array, a setup function and, if it has one, a prepare function',
    )
  }
  if (!environment.realms.includes(realm)) {
    const problem =
      realm === 'worker'
        ? `supports the realms ${JSON.stringify(environment.realms)}, not 'worker', which the isolation tiers 'none' and 'registry' run files in: it runs only at the isolation tier 'realm'`
        : `supports the realms ${JSON.stringify(environment.realms)}, not '${realm}', which the isolation tier 'realm' needs`
    throw new EnvironmentRealmError(
      `The environment ${ref.module}#${ref.export} ${problem}`,
      problem,
    )
  }
  return environment
}

/**
 * Loads the environment `ref` names for `realm` and calls its `prepare` once (an environment that
 * has none prepares to `undefined`). The context names the realm only when it is `context`.
 * @internal
 */
export async function prepareEnvironment(
  ref: EnvironmentRef,
  context: EnvironmentPrepareContext,
  realm: EnvironmentRealm,
): Promise<PreparedEnvironment> {
  const environment = await importEnvironment(ref, realm)
  const prepareContext: EnvironmentPrepareContext =
    realm === 'worker'
      ? context
      : { importProjectModule: (path) => context.importProjectModule(path), realm }
  const prepared: unknown = await environment.prepare?.(ref.options, prepareContext)
  return { environment, options: ref.options, prepared, realm }
}

/**
 * The `EnvironmentPrepareContext` of a worker, and its end.
 * @internal
 */
export interface ProjectModules extends EnvironmentPrepareContext {
  /** Forgets every module it loaded (the loader is disposed if one was made). */
  dispose(): Promise<void>
}

/**
 * Loads the project modules an environment asks for, as jest-runtime's `requireAndTranspileModule`
 * loads a custom environment: through the project's transform, with no mocks (`open` makes the
 * loader, the coordinator-mode one a global setup uses), and a file under `node_modules` or an
 * `.mjs` file by Node itself. V8's coverage leaves the loader's scripts out (`uncountedScripts`). The loader is made on the first project module, so a worker whose environments are all
 * packages (`jest-environment-jsdom`) makes none.
 * @internal
 */
export function projectModules(open: () => Promise<CoordinatorLoader>): ProjectModules {
  let loader: Promise<CoordinatorLoader> | undefined
  return {
    async importProjectModule(path) {
      if (!isAbsolute(path)) {
        throw new WorkerError(
          'ORCH_BAD_ENVIRONMENT',
          `An environment asked for the project module ${path}, which is not an absolute path`,
        )
      }
      // A package's file, and an ES module file (`.mjs`), are Node's: jest-runtime's
      // `requireAndTranspileModule` hooks `require` only, so an `.mjs` environment and what it
      // imports load untransformed, and its stack frames are the file's own.
      if (path.endsWith('.mjs') || path.split(sep).includes('node_modules')) {
        return import(pathToFileURL(path).href)
      }
      loader ??= open()
      return (await loader).import(path)
    },
    async dispose() {
      const pending = loader
      loader = undefined
      // A loader that failed to open has nothing to dispose; its error went to the environment.
      await pending?.then(
        (made) => made.dispose(),
        () => undefined,
      )
    },
  }
}

function isInstance(value: unknown): value is EnvironmentInstance {
  if (!isRecord(value)) return false
  const { global, teardown } = value
  return typeof global === 'object' && global !== null && typeof teardown === 'function'
}

/**
 * Sets the environment up for one file (scope `file`) or for the worker (scope `worker`), in the
 * realm it was prepared for, and checks the instance: a `global` object to install into and a `teardown` function to call.
 * Throws `ORCH_BAD_ENVIRONMENT` for one without.
 * @internal
 */
export async function setupEnvironment(
  loaded: PreparedEnvironment,
  context: Omit<EnvironmentSetupContext<EnvironmentOptions>, 'options' | 'realm'>,
): Promise<EnvironmentInstance> {
  const { realm } = loaded
  const instance = await loaded.environment.setup(
    { ...context, options: loaded.options, realm },
    loaded.prepared,
  )
  if (!isInstance(instance)) {
    throw await refused(
      instance,
      `The environment "${loaded.environment.name}" returned an instance without a global object and a teardown function`,
    )
  }
  if (realm === 'context' && instance.context === undefined) {
    throw await refused(
      instance,
      `The environment "${loaded.environment.name}" was set up for the realm 'context' (the isolation tier 'realm') and returned an instance without a vm context`,
    )
  }
  return instance
}

/**
 * The `ORCH_BAD_ENVIRONMENT` error for an instance `setupEnvironment` refuses, after its teardown
 * ran when it has one: `setup` ran, and what it made (a window, its timers and listeners) would
 * otherwise outlive the file. A teardown that throws is the error's `cause`.
 */
async function refused(instance: unknown, message: string): Promise<WorkerError> {
  const teardown = isRecord(instance) ? instance.teardown : undefined
  if (typeof teardown !== 'function') return new WorkerError('ORCH_BAD_ENVIRONMENT', message)
  try {
    await Reflect.apply(teardown, instance, [])
  } catch (error) {
    return new WorkerError('ORCH_BAD_ENVIRONMENT', message, { cause: error })
  }
  return new WorkerError('ORCH_BAD_ENVIRONMENT', message)
}
