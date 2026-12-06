// `import()` that the loader's rewrite never sees. The module-runner form turns every `import()` in
// a module's own source into the `__vite_ssr_dynamic_import__` binding, but code a module compiles
// at run time (`eval`, `new Function`) inherits the wrapper script's host options, and a `vm`
// script compiled with none fails such a call (`ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`). Where
// Node runs `vm` modules at all (`--experimental-vm-modules`, which jest-runtime reads the same
// way, by `vm.SourceTextModule`), every wrapper script is compiled with one worker-wide callback:
// it finds the record the calling script was compiled for and imports through the registry of the
// file running now, as the binding does for its own registry. Without the flag Node refuses any
// callback (`ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG`), so none is given and only the rewrite
// works, as before.
import * as vm from 'node:vm'

/** What `import()` loads through: a registry's `importFrom`, from the importing module's path. */
export type DynamicImporter = (specifier: string, from: string) => Promise<object>

/** The callback every wrapper script is compiled with, and what it reads. */
export interface DynamicImports {
  /** The path of the module each wrapper script was compiled for. */
  readonly scripts: WeakMap<vm.Script, string>
  /**
   * The registry of the file that ran last (set as each file's registry is made, never cleared):
   * eval'd code that runs after its file ended imports through the next file's registry, or through
   * its own file's when none has started, as the binding a module took keeps its own registry.
   */
  importer: DynamicImporter | null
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
  const modules = new WeakMap<object, Promise<vm.Module>>()
  const state: DynamicImports = {
    scripts: new WeakMap(),
    importer: null,
    callback: async (specifier, referrer) => {
      const from = state.scripts.get(referrer)
      const importer = state.importer
      if (from === undefined || importer === null) {
        throw new Error(`import('${specifier}') ran in a script the loader did not compile`)
      }
      const exports = await importer(specifier, from)
      let module = modules.get(exports)
      if (module === undefined) {
        module = namespaceModule(exports)
        modules.set(exports, module)
      }
      return module
    },
  }
  return state
}

/**
 * A module whose namespace holds `exports`' enumerable keys as they are now (Node takes only a
 * `vm.Module` or a real namespace from the callback, and the loader's exports object is neither).
 */
async function namespaceModule(exports: object): Promise<vm.Module> {
  const names = Object.keys(exports)
  const module = new vm.SyntheticModule(names, function setExports() {
    for (const name of names) this.setExport(name, Reflect.get(exports, name))
  })
  await module.link(() => {
    throw new Error('a synthetic module links nothing')
  })
  await module.evaluate()
  return module
}
