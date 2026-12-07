// The builtin `vm` served to the modules the loader evaluates under `ModulePolicy.vmThisContext:
// 'outer'`: a test file runs on the worker's own global, so Node's `vm.runInThisContext` would run
// in the test's realm. Here every call that defaults to the current context runs in one context per
// worker instead, made on first use and holding the worker's Node globals as they were when the
// loader was made (before any file's environment set the global). The loader's own use of `vm`
// imports `node:vm` itself and never meets this object.
import * as nodeVm from 'node:vm'

/**
 * The registered key under which an installed console capture's front console holds the console it
 * replaced (`packages/orchestrator/src/worker/console.ts`).
 */
const REPLACED_CONSOLE: unique symbol = Symbol.for('provino.console.replaced')

/** The worker global's own string-keyed properties, read when the loader is made. */
export type GlobalSeed = ReadonlyMap<string, PropertyDescriptor>

/**
 * Node's Web Storage globals: their getter warns when Node runs without `--localstorage-file`, so
 * they are kept as accessors and read only when the outer context's code reads them.
 */
const READ_ON_USE: ReadonlySet<string> = new Set(['localStorage', 'sessionStorage'])

/** An accessor descriptor whose getter and setter run on the worker's global. */
function bindToWorker(descriptor: PropertyDescriptor): PropertyDescriptor {
  const { get, set } = descriptor
  if (get === undefined && set === undefined) return descriptor
  const bound: PropertyDescriptor = { ...descriptor }
  if (get !== undefined) bound.get = () => get.call(globalThis)
  if (set !== undefined) bound.set = (value: unknown) => set.call(globalThis, value)
  return bound
}

/**
 * Reads the worker's global as it is now. A plain getter is kept as it is (Node's lazy globals load
 * on first read), bound to the worker's global, since the outer context's own global is not the
 * `this` Node's getter accepts (`crypto`). One with a setter is read now: Node's `process`, `Buffer` and `performance` keep
 * their value in a closure the setter writes, so an environment that assigns its own `process`
 * would change what the copied getter answers. `console` is the one the console capture replaced,
 * so the outer context's output goes to the terminal and not into a test's console entries.
 */
export function readGlobalSeed(): GlobalSeed {
  const seed = new Map<string, PropertyDescriptor>()
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    if (descriptor === undefined) continue
    const { get, set } = descriptor
    if (key === 'console' && 'value' in descriptor) {
      const replaced: unknown = Reflect.get(Object(descriptor.value), REPLACED_CONSOLE)
      seed.set(key, replaced === undefined ? descriptor : { ...descriptor, value: replaced })
      continue
    }
    seed.set(
      key,
      get === undefined || set === undefined || READ_ON_USE.has(key)
        ? bindToWorker(descriptor)
        : {
            value: get.call(globalThis),
            writable: true,
            enumerable: descriptor.enumerable ?? false,
            configurable: true,
          },
    )
  }
  return seed
}

/**
 * A context with Node's globals from `seed` and its own intrinsics (`Array`, `Object`,
 * `globalThis`): a key the new context already holds keeps the context's value, but `console`,
 * which V8 gives every context and Node replaces in its own, and `global`, which is the context's
 * own global as Node's main context has it.
 */
function makeOuterContext(seed: GlobalSeed): nodeVm.Context {
  const context = nodeVm.createContext()
  const outerGlobal = nodeVm.runInContext('globalThis', context) as object
  for (const [key, descriptor] of seed) {
    if (key === 'global' || (key !== 'console' && Object.hasOwn(outerGlobal, key))) continue
    Object.defineProperty(outerGlobal, key, descriptor)
  }
  Object.defineProperty(outerGlobal, 'global', {
    value: outerGlobal,
    writable: true,
    enumerable: false,
    configurable: true,
  })
  return context
}

/**
 * The served `vm`: Node's own members, with `runInThisContext`, `Script` (whose
 * `runInThisContext` runs there; a `Script` it makes is still Node's `vm.Script`) and
 * `compileFunction` without a `parsingContext` aimed at the outer context. The context is made on
 * the first such call and kept for the worker's life.
 */
export function createOuterVm(seed: GlobalSeed): typeof nodeVm {
  let context: nodeVm.Context | undefined
  const outer = (): nodeVm.Context => {
    context ??= makeOuterContext(seed)
    return context
  }
  class Script extends nodeVm.Script {
    override runInThisContext(options?: nodeVm.RunningScriptOptions): unknown {
      return this.runInContext(outer(), options)
    }
  }
  const runInThisContext = (code: string, options?: nodeVm.RunningCodeOptions | string): unknown =>
    nodeVm.runInContext(code, outer(), options)
  const compileFunction = (
    code: string,
    params?: readonly string[],
    options?: nodeVm.CompileFunctionOptions,
  ): ReturnType<typeof nodeVm.compileFunction> =>
    nodeVm.compileFunction(
      code,
      params,
      options?.parsingContext === undefined ? { ...options, parsingContext: outer() } : options,
    )
  // `import *` carries a `default` key naming Node's real `vm`, which `require('vm')` doesn't have.
  const { default: _default, ...members } = nodeVm as typeof nodeVm & { default?: unknown }
  return { ...members, Script, runInThisContext, compileFunction } as typeof nodeVm
}
