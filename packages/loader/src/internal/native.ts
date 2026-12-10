// The native engine (`ModulePolicy.engine: 'native'`): Node's own `import()` evaluates the
// project's setup and test files, with no module registry, mock, transform or per-module binding.
// What jest-light-runner does (its `worker-runner.js`: each test file imported again under a fresh
// URL, its setup files and everything a test file imports cached by Node for the worker), so a
// project on it sees Node's resolution, export conditions, interop and module format, and a
// function's source text as written. Everything that needs a registry (mocks, `isolateModules`,
// `resetModules`, the actual paths) is refused with `LOADER_NOT_IMPLEMENTED`: the light runner has
// none of it either.
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
  FileRegistry,
  FileRegistryOptions,
  LeakReport,
  Loader,
  LoaderOptions,
  ModuleId,
} from '@provino/types'
import { LoaderError } from '../errors.ts'
import { tierFor } from '../tier.ts'

const NOTHING_LEAKED: LeakReport = {
  restored: [],
  prototypePatches: [],
  listenersAdded: [],
  activeResources: [],
  inlinedForMocks: [],
}

function noRegistry(what: string): LoaderError {
  return new LoaderError(
    'LOADER_NOT_IMPLEMENTED',
    `${what} needs a module registry, and the native engine has none: Node's own import() loads every module of the file.`,
  )
}

/** The URL Node imports for a specifier the runner names: an absolute path, a URL, or a package. */
function urlOf(specifier: string, from: string): string {
  if (isAbsolute(specifier)) return pathToFileURL(specifier).href
  if (/^[a-z][a-z0-9+.-]*:/i.test(specifier)) return specifier
  return pathToFileURL(createRequire(from).resolve(specifier)).href
}

/**
 * A worker's loader on the native engine. One per worker, as the module runner's: a test file is
 * imported under a URL no earlier import used (this loader's own token and a count), so each file
 * evaluates its own copy, and a setup file under its plain URL, so Node evaluates it once.
 * @internal
 */
export function createNativeLoader(options: Pick<LoaderOptions, 'root' | 'resolver'>): Loader {
  // A token per loader, so two loaders in one process (an inline worker inside another) never
  // share a test file's URL.
  const token = randomUUID()
  let loads = 0

  function createFileRegistry(
    testFile: string,
    registryOptions: FileRegistryOptions,
  ): FileRegistry {
    if (registryOptions.tier === 'realm') {
      throw new LoaderError(
        'LOADER_NOT_IMPLEMENTED',
        "the native engine has no realm tier: its modules are Node's own, in the worker's realm.",
      )
    }
    // The worker builds the file's module-mock registry through the loader; nothing here asks it.
    registryOptions.moduleMocks?.({
      loadActual: () => {
        throw noRegistry('A module mock')
      },
      resolver: options.resolver,
      conditions: [],
    })
    const from = (parent: ModuleId | null | undefined): string =>
      parent ?? join(options.root, 'package.json')
    const fileRegistry: FileRegistry = {
      file: testFile,
      tier: registryOptions.tier,
      import: async <T>(specifier: string, parent?: ModuleId | null, evaluated?: () => void) => {
        loads += 1
        const url =
          specifier === testFile && parent == null
            ? `${pathToFileURL(testFile).href}?provino-native=${token}-${loads}`
            : urlOf(specifier, from(parent))
        const namespace: unknown = await import(url)
        evaluated?.()
        return namespace as T
      },
      require: <T>(specifier: string, parent?: ModuleId | null) =>
        createRequire(from(parent))(specifier) as T,
      requireActual: () => {
        throw noRegistry('requireActual')
      },
      importActual: () => Promise.reject(noRegistry('importActual')),
      registerMock: (specifier) => {
        throw noRegistry(`A module mock of '${specifier}'`)
      },
      unregisterMock: (specifier) => {
        throw noRegistry(`Unmocking '${specifier}'`)
      },
      resetModules: () => {
        throw noRegistry('resetModules')
      },
      // A test file gets a fresh URL on every load, and a setup file is Node's to cache: nothing to
      // forget.
      invalidate: () => {},
      isolateModules: () => {
        throw noRegistry('isolateModules')
      },
      isolateModulesAsync: () => Promise.reject(noRegistry('isolateModulesAsync')),
      // Node's loader tells no one what a file loaded.
      loadedModules: () => [],
      dispose: () => NOTHING_LEAKED,
      [Symbol.dispose]: () => {},
    }
    return fileRegistry
  }

  return {
    engine: 'native',
    createFileRegistry,
    tierFor,
    // Node compiles every module itself, so no script is reported and none has a map of ours.
    onModuleCompiled: () => () => {},
    getSourceMap: () => null,
    dropRecords: () => {},
    watchExternalLoads: () => () => {},
    takeLearnedExternals: () => [],
    reevaluateExternals: () => {},
    [Symbol.dispose]: () => {},
  }
}
