// T2.2: the loader (Track 2 R1, R2). One loader per worker; one registry per test file.
// `registry` gives each file fresh user-module instances and shares node_modules natively;
// `none` shares one instance map across the worker. Mocks (T2.5 + T4.8, B13c) reach every edge
// through the file's module-mock registry. `realm` runs each file's modules in its own vm context
// (`internal/realm.ts`); leak restore (T2.7) arrives with its task; the native engine is
// `native.ts`.
import { existsSync } from 'node:fs'
import type {
  CreateLoader,
  ExternalLoadWatcher,
  FileRegistry,
  FileRegistryOptions,
  LoadActual,
  Loader,
  ModuleId,
  ModuleMockRegistry,
  SharedModule,
  SharedModules,
} from '@provino/types'
import { LoaderError } from './errors.ts'
import { edgeConditions } from './internal/edge-kind.ts'
import { saveGraph } from './internal/inline.ts'
import { loaderMessage } from './internal/messages.ts'
import { createNativeLoader } from './internal/native.ts'
import {
  CODE_CACHE_WRITE_BATCH,
  createRecords,
  dropRecords,
  hostAwareResolver,
  prepareHosted,
  resolveOrMissing,
  toModuleId,
} from './internal/records.ts'
import { adoptLearnedInProcess, promoteLearned, seed, takeLearned } from './internal/reevaluate.ts'
import { type FileContext, NO_FILE, Registry } from './internal/registry.ts'
import { blankHashbang } from './internal/source.ts'
import { isEvaluableExternal } from './internal/third-party.ts'
import { pathOfUrl } from './internal/url.ts'
import { reevaluatesExternals } from './reevaluation.ts'
import { tierFor } from './tier.ts'

/** The code of the module-mock registry's error for a mock that can't stand in for a relative path. */
const UNRESOLVED_RELATIVE_MOCK = 'unresolved-relative-mock'

/**
 * Creates a worker's loader.
 * @public
 */
export const createLoader: CreateLoader = (options) => {
  if (options.engine === 'native') return createNativeLoader(options)
  const state = createRecords(options)
  // A registration resolves as an edge of its kind does (`ModulePolicy.moduleSyncCondition`).
  const conditions = edgeConditions(state.edgeKinds, options.policy.mockResolveKind)
  // A registration resolves an edge the module host answered as that edge does (`virtual:x`, a
  // plugin's alias), so its id is the one the edge asks about.
  const mockResolver =
    state.host === null ? options.resolver : hostAwareResolver(state.host, options.resolver)
  // The `none` tier: one instance map for every file in the worker.
  const shared = new Registry(state, true)
  const reevaluates = reevaluatesExternals(options.policy)

  function fileRegistry(testFile: string, registryOptions: FileRegistryOptions): FileRegistry {
    // What an earlier file's loads learned is evaluated per file from this one on (D127), and so is
    // what another worker of this process learned, whose evaluation Node holds.
    if (reevaluates) adoptLearnedInProcess(state.reevaluate, state.evaluable)
    promoteLearned(state.reevaluate)
    let registry: Registry
    if (registryOptions.tier === 'none') registry = shared
    else if (registryOptions.tier !== 'realm') registry = new Registry(state)
    else {
      // A `realm` registry runs each wrapper in the file's context, read at each evaluation. It
      // has no fallback to the worker's realm: without a reader it can't run a module at all.
      const context = registryOptions.context
      if (context === undefined) {
        throw new LoaderError(
          'LOADER_NO_REALM_CONTEXT',
          `${testFile}: a file registry at the isolation tier 'realm' needs the file's vm context (FileRegistryOptions.context)`,
        )
      }
      registry = new Registry(state, false, context)
    }
    if (registryOptions.entrySource !== undefined) {
      state.entrySources.set(testFile, registryOptions.entrySource)
    }
    const importer = (parent: ModuleId | null | undefined): string => parent ?? testFile

    /** The id the actual paths load: the specifier resolved as a mock registration resolves it. */
    const actualId = (specifier: string, from: string): string => {
      const target = resolveOrMissing(state, specifier, from, options.policy.mockResolveKind, true)
      if (target.kind === 'missing' || target.kind === 'served') throw target.error
      return target.kind === 'external' ? target.path : target.id
    }
    const loadActual: LoadActual = (id, _importer, actualOptions) => {
      const scratch = actualOptions?.scratch === true
      if (options.policy.actual === 'sync-require' || actualOptions?.sync === true) {
        return registry.actualSync(id, scratch)
      }
      return registry.actualAsync(id, scratch, actualOptions?.moduleValue === true)
    }
    const mocks: ModuleMockRegistry | null =
      registryOptions.moduleMocks?.({ loadActual, resolver: mockResolver, conditions }) ?? null
    const context: FileContext = {
      mocks,
      scope: registryOptions.moduleScope ?? null,
      process: registryOptions.fileProcess ?? null,
    }
    registry.context = context
    // An `import()` no rewrite saw (in `eval` or `new Function`) loads through this file's
    // registry when the file's async context makes it, even after the file ended
    // (`internal/dynamic-import.ts`).
    const leaveDynamicImports =
      state.dynamicImports?.enterFile((specifier, from) => registry.importFrom(specifier, from)) ??
      null
    // The shared registry outlives the file: it counts what this file asks for (`loadedModules`).
    if (registryOptions.tier === 'none') registry.beginFile()
    /**
     * Under `none` every file of the worker shares one module graph, so no module mock there is
     * right: it would miss a module an earlier file loaded and leave the modules loaded against it
     * for later files. The coordinator runs a file whose mock call it can see at `registry` (D223);
     * one it could not see (a call its hoist policy doesn't list, a computed name) gets here, from
     * any dialect, and is refused rather than half applied.
     */
    const refuseSharedMock = (specifier: string, from: string): never => {
      throw new LoaderError(
        'LOADER_MOCK_ISOLATION_NONE',
        `A module mock of '${specifier}' was registered from ${from} while ${testFile} ran under isolation 'none': every test file of a worker shares one module graph there, so the mock would miss a module an earlier file loaded and leave the modules loaded with it for later files. Provino runs a file at 'registry' when it can see a module-mock call in it or in a setup file, but it could not see this one: give the file a '@provino-isolate registry' docblock, or use isolation: 'registry'.`,
      )
    }
    const needMocks = (): ModuleMockRegistry => {
      if (mocks === null) {
        throw new LoaderError(
          'LOADER_NO_MODULE_MOCKS',
          `${testFile}'s registry has no module-mock registry (FileRegistryOptions.moduleMocks)`,
        )
      }
      return mocks
    }

    /**
     * The test file's own load. Where a mock can't stand in for a relative path, the dialect may
     * name the test file in the error (Vitest's module runner does; an import from inside a test
     * doesn't go through here).
     */
    const loadEntry = async (specifier: string, evaluated?: () => void): Promise<object> => {
      try {
        return await registry.load(specifier, testFile, true, evaluated)
      } catch (error) {
        const code = error instanceof Error ? Reflect.get(error, 'code') : undefined
        if (code !== UNRESOLVED_RELATIVE_MOCK || !(error instanceof Error)) throw error
        const message = loaderMessage(options.policy, 'unresolved-mock-import', {
          message: error.message,
          importer: testFile,
        })
        if (message === undefined) throw error
        throw new LoaderError('LOADER_UNRESOLVED_MOCK', message, { cause: error })
      }
    }

    const fileRegistry: FileRegistry = {
      file: testFile,
      tier: registryOptions.tier,
      import: <T>(specifier: string, parent?: ModuleId | null, evaluated?: () => void) =>
        (parent == null
          ? specifier === testFile
            ? loadEntry(specifier, evaluated)
            : registry.load(specifier, testFile, false)
          : registry.importFrom(specifier, parent)) as Promise<T>,
      require: <T>(specifier: string, parent?: ModuleId | null) =>
        (parent == null
          ? registry.loadSync(specifier, testFile, specifier === testFile)
          : registry.requireFrom(specifier, parent)) as T,
      importActual: async <T>(specifier: string, parent?: ModuleId | null) => {
        const from = importer(parent)
        if (state.host !== null) await prepareHosted(state, state.host, specifier, from)
        return (await registry.actualAsync(actualId(specifier, from))) as T
      },
      requireActual: <T>(specifier: string, parent?: ModuleId | null) =>
        registry.actualSync(actualId(specifier, importer(parent))) as T,
      registerMock: (specifier, parent, spec, mockOptions) => {
        if (registryOptions.tier === 'none') refuseSharedMock(specifier, importer(parent))
        needMocks().register(specifier, spec, {
          from: importer(parent),
          ...(mockOptions?.virtual === true ? { virtual: true } : {}),
        })
      },
      unregisterMock: (specifier, parent) => {
        needMocks().register(specifier, { kind: 'unmock' }, { from: importer(parent) })
      },
      resetModules: () => {
        registry.reset()
        mocks?.onResetModules()
      },
      invalidate: (specifier, parent) => registry.invalidate(specifier, importer(parent)),
      isolateModules: (fn) => {
        mocks?.enterIsolation('isolateModules', 'isolateModulesAsync')
        try {
          return registry.isolate(fn)
        } finally {
          mocks?.exitIsolation()
        }
      },
      isolateModulesAsync: async (fn) => {
        mocks?.enterIsolation('isolateModulesAsync', 'isolateModules')
        try {
          return await registry.isolateAsync(fn)
        } finally {
          mocks?.exitIsolation()
        }
      },
      // Counted per file under `none` (`beginFile`), every instance of a file's own registry.
      loadedModules: () => registry.loadedByFile(),
      leakTargets: () => [registry],
      dispose: () => {
        // A record that already existed never took it.
        state.entrySources.delete(testFile)
        leaveDynamicImports?.()
        mocks?.dispose()
        // What the file inlined, for its report; under `none` the instances go too, so the next
        // file sees the shared module.
        const inlinedForMocks = registry.inlined()
        if (registryOptions.tier === 'none') registry.dropInlined()
        // Under `none` the registry outlives the file: a later file sets its own context, and
        // code the file left behind finds no disposed registry in the meantime.
        if (registry.context === context) {
          registry.context = NO_FILE
          registry.endFile()
        }
        if (registryOptions.tier !== 'none') registry.reset()
        // Every script the file compiled has run by now, so its entry holds the functions the
        // file's tests compiled lazily too. A file that left few waiting adds no pack of its own.
        const { codeCache } = state
        if (codeCache !== null && codeCache.pending >= CODE_CACHE_WRITE_BATCH) codeCache.write()
        return {
          restored: [],
          prototypePatches: [],
          listenersAdded: [],
          activeResources: [],
          inlinedForMocks,
        }
      },
      [Symbol.dispose]: () => {
        fileRegistry.dispose()
      },
    }
    return fileRegistry
  }

  // The `none` tier's shared instances, for the worker's shared-state check (B29b). The registry
  // calls a listener only while one is set, so a worker that never asks pays nothing per module.
  const evaluatedListeners = new Set<(module: SharedModule) => void>()
  const tellEvaluated = (module: SharedModule): void => {
    for (const listener of evaluatedListeners) listener(module)
  }
  // Its windows around an external's first native load: what a package writes as it loads is no
  // file's. Each watcher's throw is its own, and every window is closed.
  const externalWatchers = new Set<ExternalLoadWatcher>()
  const openExternal = (path: string): (() => void) | null => {
    const ends: (() => boolean)[] = []
    for (const watcher of externalWatchers) {
      try {
        const end = watcher(path)
        if (end !== null) ends.push(end)
      } catch {
        // A watcher that fails watches nothing.
      }
    }
    if (ends.length === 0) return null
    return () => {
      for (const end of ends) {
        try {
          end()
        } catch {
          // The load happened whatever a watcher's end did.
        }
      }
    }
  }
  const sharedModules: SharedModules = {
    get: (id) => shared.sharedModule(id),
    watchExternalLoads: (watcher) => {
      externalWatchers.add(watcher)
      shared.onExternalLoad = openExternal
      return () => {
        externalWatchers.delete(watcher)
        if (externalWatchers.size === 0) shared.onExternalLoad = null
      }
    },
    onEvaluated: (listener) => {
      evaluatedListeners.add(listener)
      shared.onEvaluated = tellEvaluated
      return () => {
        evaluatedListeners.delete(listener)
        if (evaluatedListeners.size === 0) shared.onEvaluated = null
      }
    },
  }

  const loader: Loader = {
    engine: 'runner',
    createFileRegistry: fileRegistry,
    tierFor,
    onModuleCompiled: (listener) => {
      state.listeners.add(listener)
      return () => {
        state.listeners.delete(listener)
      }
    },
    getSourceMap: (id) => state.records.get(id)?.map ?? null,
    dropRecords: (paths) => {
      dropRecords(state, paths)
    },
    compiledModule: (url) => {
      // V8 reports a vm script by the `file:` URL of its filename; a path is accepted too.
      const path = pathOfUrl(url)
      const record = state.records.get(toModuleId(path))
      if (record === undefined || record.wrapperLength === null || record.builtIn) return null
      return {
        path: record.path,
        // What V8 compiled after the wrapper (the hashbang a comment, the same length).
        code: blankHashbang(record.source),
        wrapperLength: record.wrapperLength,
        map: record.map,
        transformKey: record.transformKey,
      }
    },
    watchExternalLoads: (watcher) => {
      // With the policy off nothing is watched, so no window is ever opened.
      if (!reevaluates) return () => {}
      state.reevaluate.watchers.add(watcher)
      return () => {
        state.reevaluate.watchers.delete(watcher)
      }
    },
    takeLearnedExternals: () => takeLearned(state.reevaluate),
    sharedModules: () => sharedModules,
    reevaluateExternals: (paths) => {
      if (!reevaluates) return
      // A set from an earlier run may name a file a reinstall removed, or one the loader can't
      // evaluate itself: those stay shared.
      seed(
        state.reevaluate,
        paths.filter((path) => isEvaluableExternal(path, state.inlineRules) && existsSync(path)),
      )
    },
    [Symbol.dispose]: () => {
      // Once per worker, with everything its files scanned.
      saveGraph(state.inline)
      // What no file end wrote: the last files' few scripts, a worker's only file.
      state.codeCache?.write()
      state.codeCache?.close()
      state.records.clear()
      state.externals.clear()
      state.required.clear()
      state.listeners.clear()
      state.reevaluate.watchers.clear()
      shared.reset()
      shared.context = NO_FILE
      shared.onEvaluated = null
      shared.onExternalLoad = null
      evaluatedListeners.clear()
      externalWatchers.clear()
    },
  }
  return loader
}
