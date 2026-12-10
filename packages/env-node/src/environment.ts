// Track 8 T8.2 (node part) and T8.3 (`@provino/env-node`, realm `worker`). The node environment
// does not build a global: test code sees the worker's own, and the file's changes to it are
// undone when the file ends. Realm `context` (the `realm` isolation tier) builds a vm context of
// the file's own, populated as jest-environment-node 30.5.2 populates its own.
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
 * With realm `context` (the `realm` isolation tier) `setup` builds a vm context of the file's own
 * instead, populated as jest-environment-node populates its own, and returns it as `context`. Its
 * teardown restores nothing: the context goes with the file.
 *
 * Call it once per file (scope `file`) or once per worker (scope `worker`).
 * @public
 */
export const nodeEnvironment: Environment<'node'> = {
  name: 'node',
  realms: ['worker', 'context'],
  // Once per worker, before its first file's modules load, as jest-environment-node 30.5.2 reads
  // the global's names as the package loads (`build/index.js` L72-L78). Only a worker whose files
  // get a context of their own reads them: the worker realm needs none.
  prepare(_options, context): NodeGlobals | undefined {
    return context?.realm === 'context' ? readNodeGlobals() : undefined
  },
  setup(context, prepared): EnvironmentInstance {
    if (context.realm === 'context') return setUpContext(context, globalsFor(prepared))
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

/** How `setUpContext` puts one worker global on a context, decided once per key as the names are read. */
type GlobalPlan =
  /** Web Storage: read through, never cached. */
  | { readonly kind: 'storage'; readonly enumerable: boolean }
  /** A configurable global: a getter that reads the worker's once and settles as a value. */
  | { readonly kind: 'lazy'; readonly enumerable: boolean }
  /** A non-configurable data property: copied as it is. */
  | { readonly kind: 'value'; readonly descriptor: PropertyDescriptor }
  /** A non-configurable accessor: its getter and setter, as they are. */
  | { readonly kind: 'accessor'; readonly descriptor: PropertyDescriptor }

type NodeGlobals = ReadonlyMap<string, GlobalPlan>

/** What `prepare` read for a context, or the same read now for a `setup` called without it. */
function globalsFor(prepared: unknown): NodeGlobals {
  return prepared instanceof Map ? prepared : readNodeGlobals()
}

// Recorded: `realm/node-context-globals` (held by `provino`'s `jest-realm.test.ts`)
/** What jest-environment-node 30.5.2 leaves out of a context (`denyList`, `build/index.js` L64-L66). */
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

// Recorded: `realm/node-context-globals` (held by `provino`'s `jest-realm.test.ts`)
/** Web Storage (Node 25+): passed through, never cached (`build/index.js` L67-L71, L122-L135). */
const STORAGE_GLOBALS: ReadonlySet<string> = new Set(['localStorage', 'sessionStorage'])

// Recorded: `realm/node-context-globals` (held by `provino`'s `jest-realm.test.ts`)
/** `build/index.js` L72-L78: every own name of the global but the denied ones, with its descriptor. */
function readNodeGlobals(): NodeGlobals {
  const globals = new Map<string, GlobalPlan>()
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (DENY_LIST.has(key)) continue
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    if (descriptor !== undefined) globals.set(key, planOf(key, descriptor))
  }
  return globals
}

// Recorded: `realm/node-context-globals` (held by `provino`'s `jest-realm.test.ts`)
/** `build/index.js` L122-L177: how the constructor puts the global `key` on its context. */
function planOf(key: string, descriptor: PropertyDescriptor): GlobalPlan {
  const enumerable = descriptor.enumerable ?? false
  if (STORAGE_GLOBALS.has(key)) return { kind: 'storage', enumerable }
  if (descriptor.configurable === true) return { kind: 'lazy', enumerable }
  return 'value' in descriptor
    ? {
        kind: 'value',
        descriptor: {
          configurable: false,
          enumerable,
          value: descriptor.value,
          writable: descriptor.writable ?? false,
        },
      }
    : {
        kind: 'accessor',
        descriptor: {
          configurable: false,
          enumerable,
          ...(descriptor.get === undefined ? {} : { get: descriptor.get }),
          ...(descriptor.set === undefined ? {} : { set: descriptor.set }),
        },
      }
}

/**
 * A vm context populated as jest-environment-node 30.5.2's constructor populates its own
 * (`build/index.js` L108-L194; Jest hands `createContext` a recording proxy for its teardown's
 * deletions, which this does without): each worker global the context lacks becomes a lazy getter
 * that reads the worker's once (a configurable one), or is copied as it is (a non-configurable
 * one, L163-L177); Web Storage reads through; `global` is the context's global (L180);
 * `Buffer`, `ArrayBuffer` and `Uint8Array` are the worker's (L181-L186); `Symbol.asyncDispose`
 * and `dispose` are Node's (L188-L194). Then the file's `process` (jest-util's
 * `installCommonGlobals`, L187) and `console` (jest-runner 30.5.2's `runTest` sets the file's
 * console on the global). `Error.stackTraceLimit` (L198) is the worker's to set.
 */
function setUpContext(
  context: EnvironmentSetupContext<Record<string, never>>,
  globals: NodeGlobals,
): EnvironmentInstance {
  const vmContext = createContext()
  const global = runInContext('this', vmContext) as typeof globalThis
  const contextGlobals = new Set(Object.getOwnPropertyNames(global))
  for (const [key, plan] of globals) {
    if (contextGlobals.has(key)) continue
    if (plan.kind === 'value' || plan.kind === 'accessor') {
      Object.defineProperty(global, key, plan.descriptor)
      continue
    }
    const { enumerable } = plan
    const settle = (value: unknown): void => {
      Object.defineProperty(global, key, { configurable: true, enumerable, value, writable: true })
    }
    if (plan.kind === 'storage') {
      Object.defineProperty(global, key, {
        configurable: true,
        enumerable,
        get: () => Reflect.get(globalThis, key),
        set: settle,
      })
      continue
    }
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
  }
  const target = global as unknown as Record<string, unknown>
  target.global = global
  target.Buffer = Buffer
  target.ArrayBuffer = ArrayBuffer
  target.Uint8Array = Uint8Array
  target.process = context.processObject === 'per-file' ? createFileProcess() : process
  target.console = context.console
  const contextSymbol = target.Symbol as {
    for(key: string): symbol
    asyncDispose?: symbol
    dispose?: symbol
  }
  if ('asyncDispose' in Symbol && contextSymbol.asyncDispose === undefined) {
    contextSymbol.asyncDispose = contextSymbol.for('nodejs.asyncDispose')
    contextSymbol.dispose = contextSymbol.for('nodejs.dispose')
  }
  return {
    global,
    context: vmContext,
    teardown(): undefined {
      return undefined
    },
  }
}
