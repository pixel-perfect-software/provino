// Track 8 T8.2 (node part) and T8.3 (`@provino/env-node`, realm `worker`). The node environment
// does not build a global: test code sees the worker's own, and the file's changes to it are
// undone when the file ends. Realm `context` (a vm context with Node's globals) needs the `realm`
// isolation tier, T2.8.
import { performance } from 'node:perf_hooks'
import { createContext, runInContext } from 'node:vm'
import { createFileProcess, leakReport, snapshotProperties } from '@provino/env-shared'
import type {
  Environment,
  EnvironmentInstance,
  EnvironmentSetupContext,
  EnvironmentTeardownReport,
} from '@provino/types'
import { NodeEnvironmentError } from './errors.ts'

/**
 * The Node test environment.
 *
 * `setup` returns the worker's `globalThis` and remembers every own property of it, string and
 * symbol keys, with its descriptor. `teardown` puts the global back: it deletes the keys added
 * since, and redefines every key whose descriptor changed or that was deleted, comparing values
 * and accessor functions by identity and the flags (`writable`, `enumerable`, `configurable`) by
 * value. Afterwards the global's property names and every original descriptor equal the ones
 * `setup` saw. A key that was deleted and restored moves to the end of its group (string keys,
 * then symbols); the order of every key that was never deleted is kept.
 *
 * An assignment to a get/set accessor whose value lives in a closure (Node's `process`, `Buffer`
 * and `performance`) leaves the descriptor unchanged, so `setup` wraps those setters: the first
 * assignment records the old value, `teardown` assigns it back and puts the original setter back.
 *
 * With `processObject: 'per-file'` in the context, `setup` installs a copy of the worker's
 * `process` for the file (`createFileProcess`: listeners and an `env` of its own, as Jest gives
 * each file), and `teardown` puts the worker's back.
 *
 * A key that cannot be restored (an added property that is not configurable, so `delete` fails)
 * is a warning, not a failure (decision D22): `teardown` restores everything else, then returns
 * an `EnvironmentTeardownReport` that names the keys in `leakedGlobals`. The file passes; the
 * worker warns and tells the coordinator, which recycles the worker. A clean teardown returns
 * nothing. The isolation tier `realm` gives each file its own global.
 *
 * Call it once per file (scope `file`) or once per worker (scope `worker`). Only the `worker`
 * realm is supported: `setup` throws `ENV_NODE_REALM_UNSUPPORTED` for `context`.
 * @public
 */
export const nodeEnvironment: Environment<'node'> = {
  name: 'node',
  realms: ['worker', 'context'],
  setup(context): EnvironmentInstance {
    if (context.realm === 'context') {
      // The worker's own global names, read once per worker, before its first file's modules load,
      // as jest-environment-node 30.5.2 reads them as it loads (`nodeGlobals`).
      nodeGlobals ??= readNodeGlobals()
      return setUpContext(context, nodeGlobals)
    }
    if (context.realm !== 'worker') {
      throw new NodeEnvironmentError(
        'ENV_NODE_REALM_UNSUPPORTED',
        `The node environment supports the 'worker' and 'context' realms, not '${String(context.realm)}'.`,
      )
    }
    const snapshot = snapshotProperties(globalThis)
    // After the snapshot, so the assignment goes through its wrapped setter and teardown puts the
    // worker's `process` back.
    if (context.processObject === 'per-file') globalThis.process = createFileProcess()
    return {
      global: globalThis,
      teardown(): EnvironmentTeardownReport | undefined {
        return leakReport(snapshot.restore())
      },
    }
  },
}

/** The worker's global names for a context, read at the first `context` setup. */
let nodeGlobals: ReadonlyMap<string, PropertyDescriptor> | undefined

/** The globals jest-environment-node 30.5.2 leaves out of a context (`denyList`). */
const DENY_LIST: ReadonlySet<string> = new Set([
  'GLOBAL',
  'root',
  'global',
  'globalThis',
  'Buffer',
  'ArrayBuffer',
  'Uint8Array',
  'jest-symbol-do-not-touch',
])

/** Node 25+'s Web Storage, passed through and never cached (jest-environment-node 30.5.2). */
const STORAGE_GLOBALS: ReadonlySet<string> = new Set(['localStorage', 'sessionStorage'])

/** Where the worker's profile hook finds the context's creation time (B31 Phase 1 prototype). */
const REALM_PROFILE_KEY: unique symbol = Symbol.for('provino.realmProfile') as never

function readNodeGlobals(): ReadonlyMap<string, PropertyDescriptor> {
  const globals = new Map<string, PropertyDescriptor>()
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (DENY_LIST.has(key)) continue
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    if (descriptor !== undefined) globals.set(key, descriptor)
  }
  return globals
}

/**
 * A vm context populated as jest-environment-node 30.5.2's constructor populates its own
 * (`build/index.js`): each worker global the context lacks becomes a lazy getter that reads the
 * worker's once (a configurable one), or is copied as it is (a non-configurable one); Web Storage
 * reads through; `global` is the context's global; `Buffer`, `ArrayBuffer` and `Uint8Array` are
 * the worker's; `Symbol.asyncDispose` and `dispose` are Node's. Then the file's `process` and
 * `console`, as `installCommonGlobals` and jest-runtime set them. Nothing is restored at
 * teardown: the context goes with the file.
 */
function setUpContext(
  context: EnvironmentSetupContext<Record<string, never>>,
  nodeGlobals: ReadonlyMap<string, PropertyDescriptor>,
): EnvironmentInstance {
  const start = performance.now()
  const vmContext = createContext()
  const global = runInContext('this', vmContext) as typeof globalThis
  const own = new Set(Object.getOwnPropertyNames(global))
  for (const [key, descriptor] of nodeGlobals) {
    if (own.has(key)) continue
    const enumerable = descriptor.enumerable ?? false
    const settle = (value: unknown): void => {
      Object.defineProperty(global, key, { configurable: true, enumerable, value, writable: true })
    }
    if (STORAGE_GLOBALS.has(key)) {
      Object.defineProperty(global, key, {
        configurable: true,
        enumerable,
        get: () => Reflect.get(globalThis, key),
        set: settle,
      })
    } else if (descriptor.configurable === true) {
      Object.defineProperty(global, key, {
        configurable: true,
        enumerable,
        get() {
          const value: unknown = Reflect.get(globalThis, key)
          settle(value)
          return value
        },
        set: settle,
      })
    } else {
      Object.defineProperty(global, key, { ...descriptor, configurable: false })
    }
  }
  const target = global as unknown as Record<string, unknown>
  target.global = global
  target.Buffer = Buffer
  target.ArrayBuffer = ArrayBuffer
  target.Uint8Array = Uint8Array
  target.process = context.processObject === 'per-file' ? createFileProcess() : process
  target.console = context.console
  const contextSymbol = target.Symbol as Record<string, unknown>
  if (!('asyncDispose' in contextSymbol)) {
    contextSymbol.asyncDispose = Symbol.for('nodejs.asyncDispose')
    contextSymbol.dispose = Symbol.for('nodejs.dispose')
  }
  const contextUs = (performance.now() - start) * 1000
  const instance: EnvironmentInstance = {
    global,
    context: vmContext,
    teardown(): undefined {
      return undefined
    },
  }
  Object.defineProperty(instance, REALM_PROFILE_KEY, { value: { contextUs } })
  return instance
}
