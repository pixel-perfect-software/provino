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

/**
 * The globals the outer context takes from the worker in place of its own. `ArrayBuffer` and
 * `Uint8Array`: jest-environment-node 30.5.2 gives a test's context its main context's (with
 * `Buffer`, which the outer context has no own copy of), so a `Uint8Array` crosses between the two
 * as one class. `ArrayBuffer` is wrapped (`sharedArrayBuffer`) so it also accepts the context's own
 * array buffers: Jest's main context is one realm, so a `WebAssembly.Memory`'s buffer or an
 * `Int32Array`'s there is an `ArrayBuffer` of the class the test shares. `WebAssembly` stays the
 * context's own (as in Jest's main context), so what it returns (functions, promises, arrays) is
 * that context's `Function`, `Promise` and `Array`. The context's other intrinsics stay its own, so
 * code run there that mixes them with the worker's `Uint8Array` (as an `Object`) sees two realms
 * where Jest's main context is one: a declared divergence
 * (`module/vm-outer-context-intrinsics`, `mixed-realm.txt`). `console`, not an intrinsic, is V8's
 * in every context and Node's in its own.
 */
const FROM_WORKER: ReadonlySet<string> = new Set(['console', 'ArrayBuffer', 'Uint8Array'])

/**
 * The worker's `ArrayBuffer`, with an `instanceof` that also accepts the context's own array
 * buffers (`own`, read from the context before it is overridden). A proxy forwards everything else
 * (`construct` with a `newTarget`, `isView`, `prototype`), so `new ArrayBuffer(n)` there is the
 * worker's. The check is exact: a non-null object whose chain holds either prototype, never a
 * primitive.
 */
function sharedArrayBuffer(own: unknown): unknown {
  const worker = Reflect.get(globalThis, 'ArrayBuffer') as typeof ArrayBuffer
  const ownPrototype: unknown = Reflect.get(Object(own), 'prototype')
  const protoOf = Object.prototype.isPrototypeOf
  const hasInstance = (value: unknown): boolean =>
    value !== null &&
    typeof value === 'object' &&
    (protoOf.call(worker.prototype, value) ||
      (typeof ownPrototype === 'object' &&
        ownPrototype !== null &&
        protoOf.call(ownPrototype, value)))
  return new Proxy(worker, {
    get: (target, key, receiver) =>
      key === Symbol.hasInstance ? hasInstance : Reflect.get(target, key, receiver),
  })
}

/**
 * The error classes whose outer copy also takes the worker's instances (`takeWorkerErrors`); one the
 * running Node lacks (`SuppressedError` before Node 24) is skipped.
 */
const ERROR_CLASSES: readonly string[] = [
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'SuppressedError',
]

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
 * Makes `instanceof` with the outer context's own error classes hold for the worker's errors too.
 * Jest makes a failed `require`'s error in its main context, where this-context code runs, while
 * the loader makes it in the worker's realm. The classes stay the context's own, so an error its
 * own code throws (V8's `TypeError` for `null.x`) is still an `Error` there and not the test's,
 * as in Jest. A subclass the context's code declares inherits the check but answers as before.
 */
function takeWorkerErrors(outerGlobal: object, seed: GlobalSeed): void {
  const ordinary = Function.prototype[Symbol.hasInstance]
  for (const name of ERROR_CLASSES) {
    const own: unknown = Reflect.get(outerGlobal, name)
    const worker: unknown = seed.get(name)?.value
    if (typeof own !== 'function' || typeof worker !== 'function' || own === worker) continue
    Object.defineProperty(own, Symbol.hasInstance, {
      value(this: unknown, value: unknown): boolean {
        return ordinary.call(this, value) || (this === own && ordinary.call(worker, value))
      },
      writable: true,
      enumerable: false,
      configurable: true,
    })
  }
}

/**
 * A context with Node's globals from `seed` and its own intrinsics (`Array`, `Object`,
 * `globalThis`): a key the new context already holds keeps the context's value, except the ones in
 * `FROM_WORKER` and `global`, which is the context's own global as Node's main context has it.
 * Its error classes also take the worker's errors (`takeWorkerErrors`).
 */
function makeOuterContext(seed: GlobalSeed): nodeVm.Context {
  const context = nodeVm.createContext()
  const outerGlobal = nodeVm.runInContext('globalThis', context) as object
  for (const [key, descriptor] of seed) {
    if (key === 'global' || (!FROM_WORKER.has(key) && Object.hasOwn(outerGlobal, key))) continue
    Object.defineProperty(
      outerGlobal,
      key,
      key === 'ArrayBuffer' && 'value' in descriptor
        ? { ...descriptor, value: sharedArrayBuffer(Reflect.get(outerGlobal, key)) }
        : descriptor,
    )
  }
  takeWorkerErrors(outerGlobal, seed)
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
