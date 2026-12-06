// `import()` that the loader's rewrite never sees. The module-runner form turns every `import()` in
// a module's own source into the `__vite_ssr_dynamic_import__` binding, but code a module compiles
// at run time (`eval`, `new Function`) inherits the wrapper script's host options, and a `vm`
// script compiled with none fails such a call (`ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`). Where
// Node runs `vm` modules at all (`--experimental-vm-modules`, which jest-runtime reads the same
// way, by `vm.SourceTextModule`), every wrapper script is compiled with one worker-wide callback:
// it finds the record the calling script was compiled for and imports through the registry of the
// file the call belongs to, as the binding does for its own registry. Without the flag Node refuses
// any callback (`ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG`), so none is given and only the
// rewrite works, as before.
//
// Which file a call belongs to is read from the async context, as the worker reads a callback's
// file (`fileScope` in the orchestrator's runner): one script serves every registry, so the script
// can't say. A file's registry enters its importer for the rest of the async context that made it,
// so the file's code and everything it schedules carry it, and a call file A left behind (a timer,
// a promise reaction) loads through A's own registry, by then reset, as a `require` A left behind
// does, never through the registry of the file running then. Jest stops such a call instead
// ("You are trying to `import` a file after the Jest environment has been torn down.", and exit
// code 1); Provino prints that for no late load, a `require` included. A call that lost its async
// context (a native addon's callback) falls back to the file running now, as the runner's
// `fallback` does, and to none once that file is disposed.
import { AsyncLocalStorage } from 'node:async_hooks'
import * as vm from 'node:vm'

/** What `import()` loads through: a registry's `importFrom`, from the importing module's path. */
export type DynamicImporter = (specifier: string, from: string) => Promise<object>

/** The callback every wrapper script is compiled with, and what it reads. */
export interface DynamicImports {
  /** The path of the module each wrapper script was compiled for. */
  readonly scripts: WeakMap<vm.Script, string>
  /**
   * Makes `importer` the one for the rest of the calling async context (a file's code and what it
   * schedules) and the fallback for a call with no context; the function returned ends the
   * fallback, if it is still this one (call it as the file is disposed).
   */
  readonly enterFile: (importer: DynamicImporter) => () => void
  /** For `ScriptOptions.importModuleDynamically`. */
  readonly callback: vm.DynamicModuleLoader<vm.Script>
}

/**
 * Whether a module's code may call `import()` in code it compiles at run time: its text names
 * `import` and `eval` or `Function`. A module that builds such code from text it never names
 * (a string another module gave it) is not seen.
 */
export function compilesImport(source: string): boolean {
  return source.includes('import') && (source.includes('eval') || source.includes('Function'))
}

/** Whether this Node runs `vm` modules (`--experimental-vm-modules`); read without the type. */
function vmModulesEnabled(): boolean {
  return typeof Reflect.get(vm, 'SourceTextModule') === 'function'
}

/**
 * The worker's callback state, or `null` where Node has no `vm` modules. `enabled` is the probe;
 * a test passes its own.
 */
export function createDynamicImports(enabled: boolean = vmModulesEnabled()): DynamicImports | null {
  if (!enabled) return null
  // One module per exports object, so two `import()`s of one module get one namespace.
  const modules = new WeakMap<object, NamespaceModule>()
  const files = new AsyncLocalStorage<DynamicImporter>()
  let current: DynamicImporter | null = null
  const state: DynamicImports = {
    scripts: new WeakMap(),
    enterFile: (importer) => {
      files.enterWith(importer)
      current = importer
      return () => {
        if (current === importer) current = null
      }
    },
    callback: async (specifier, referrer) => {
      const from = state.scripts.get(referrer)
      const importer = files.getStore() ?? current
      if (from === undefined || importer === null) {
        throw new Error(`import('${specifier}') ran in a script the loader did not compile`)
      }
      const exports = await importer(specifier, from)
      let module = modules.get(exports)
      if (module === undefined) {
        module = namespaceModule(exports)
        modules.set(exports, module)
      } else {
        module.refresh()
      }
      return module.ready
    },
  }
  return state
}

/** A synthetic module over an exports object, and how to read its values into it again. */
interface NamespaceModule {
  readonly ready: Promise<vm.Module>
  /** Sets every binding to the exports' value now (once the module has evaluated). */
  readonly refresh: () => void
}

/**
 * A module whose namespace holds `exports`' enumerable keys (Node takes only a `vm.Module` or a
 * real namespace from the callback, and the loader's exports object is neither). Its bindings are
 * the values as they are at each `import()`, not live between: a synthetic module's binding
 * changes only when it is set, so `m.bump(); m.count` reads the count from before the call, where
 * Jest's namespace (a real module's) reads the new one.
 */
function namespaceModule(exports: object): NamespaceModule {
  const names = Object.keys(exports)
  const module = new vm.SyntheticModule(names, function setExports() {
    for (const name of names) this.setExport(name, Reflect.get(exports, name))
  })
  const ready = (async () => {
    await module.link(() => {
      throw new Error('a synthetic module links nothing')
    })
    await module.evaluate()
    return module
  })()
  return {
    ready,
    refresh: () => {
      if (module.status !== 'evaluated') return
      for (const name of names) module.setExport(name, Reflect.get(exports, name))
    },
  }
}
