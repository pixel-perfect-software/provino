// Track 8 T8.3 (`@provino/env-jsdom`, realm `worker`). A fresh jsdom window per file, populated onto
// the worker's own global (R1 option B) and, when the file ends, closed and removed so that the
// global's names and descriptors are as they were. The semantics of what is copied are Vitest's
// (`@provino/env-shared`'s `populateGlobal`); the options and the error-event bridge follow
// Vitest's `jsdom` environment and Jest's `jest-environment-jsdom`.
import worker from 'node:process'
import {
  createFileProcess,
  leakReport,
  linkWindowRoots,
  linkWindowToJSON,
  populateGlobal,
  snapshotProperties,
} from '@provino/env-shared'
import type {
  Environment,
  EnvironmentInstance,
  EnvironmentOptionsMap,
  EnvironmentTeardownReport,
} from '@provino/types'
import type { DOMWindow } from 'jsdom'
import { JsdomEnvironmentError } from './errors.ts'
import { installStandIns } from './stand-ins.ts'
import { createDom, type JsdomModule } from './window.ts'

/**
 * The options of the jsdom environment: `url`, `html`, `userAgent`, `pretendToBeVisual`,
 * `customExportConditions` (read by the policy's `environmentConditions`, not here), `standIns`
 * (browser APIs jsdom lacks, off here and on for a native project) and `jsdom`, anything else the
 * `JSDOM` constructor takes.
 * @public
 */
export type JsdomEnvironmentOptions = EnvironmentOptionsMap['jsdom']

/**
 * What `setup` reads: `JsdomEnvironmentOptions`, except that `jsdom` may hold values no config can
 * (a dialect's adapter hands a live `CookieJar` to it in the worker). A config's options are JSON.
 * @public
 */
export type JsdomSetupOptions = Omit<JsdomEnvironmentOptions, 'jsdom'> & {
  readonly jsdom?: Readonly<Record<string, unknown>>
}

function isPrepared(value: unknown): value is JsdomModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    'JSDOM' in value &&
    typeof value.JSDOM === 'function' &&
    'VirtualConsole' in value &&
    typeof value.VirtualConsole === 'function'
  )
}

/**
 * Node's own fetch family, which the window gets instead of jsdom's (jsdom has none, or one that
 * can't take a Node body). Vitest overrides the same names.
 */
const NODE_OVERRIDES = [
  'fetch',
  'Request',
  'Response',
  'Headers',
  'AbortController',
  'AbortSignal',
  'URLSearchParams',
] as const

/** Names jsdom lacks and Node has; copied when the window has none. */
const NODE_FILLS = [
  'structuredClone',
  'BroadcastChannel',
  'MessageChannel',
  'MessagePort',
  'TextEncoder',
  'TextDecoder',
] as const

/**
 * A window `error` event with no listener of the test's own is an uncaught exception, as in a
 * browser's console (Jest and Vitest do the same): the event is prevented and the error goes to
 * the process's `uncaughtException`, where the runtime charges it. Returns the way to remove it.
 */
function bridgeErrors(win: DOMWindow): () => void {
  let userListeners = 0
  const add = win.addEventListener.bind(win)
  const remove = win.removeEventListener.bind(win)
  const bridge = (event: ErrorEvent): void => {
    if (userListeners === 0 && event.error != null) {
      event.preventDefault()
      // The worker's own `process`, where the runtime listens: the file's global one may be a
      // copy (`processObject: 'per-file'`), which nothing in the worker hears.
      worker.emit('uncaughtException', event.error)
    }
  }
  add('error', bridge as EventListener)
  const counted: typeof win.addEventListener = (...args: Parameters<typeof add>) => {
    if (args[0] === 'error') userListeners++
    return add(...args)
  }
  const uncounted: typeof win.removeEventListener = (...args: Parameters<typeof remove>) => {
    if (args[0] === 'error' && userListeners > 0) userListeners--
    return remove(...args)
  }
  win.addEventListener = counted
  win.removeEventListener = uncounted
  return () => {
    remove('error', bridge as EventListener)
  }
}

/**
 * The jsdom test environment.
 *
 * `prepare` imports the project's `jsdom` once per worker (a missing package is
 * `ENV_JSDOM_NOT_INSTALLED`). `setup` makes a new `JSDOM` from the options, puts its window on the
 * worker's `globalThis` with `populateGlobal` and returns that global. `teardown` closes the
 * window and puts the global back from a descriptor snapshot taken before the window went on
 * (what `populateGlobal` changed and whatever the test added or changed), so afterwards the
 * global's property names and every original descriptor equal
 * what `setup` saw. A key it cannot restore is a warning, not a failure (decision D22): the
 * teardown returns a report naming it.
 *
 * Window `error` events with no listener of the test's own become uncaught exceptions.
 *
 * With `windowIntrinsics: 'worker'` in the context, `setup` re-links the window's prototype roots
 * to the worker's `Object.prototype` and `Error.prototype` (`@provino/env-shared`'s
 * `linkWindowRoots`), so `document.createElement('div') instanceof Object` holds in a test.
 *
 * With `processObject: 'per-file'` in the context, `setup` also installs a copy of the worker's
 * `process` for the file (listeners and an `env` of its own), which teardown removes.
 *

 * Only the `worker` realm is supported: `setup` throws `ENV_JSDOM_REALM_UNSUPPORTED` for
 * `context`, which needs the `realm` isolation tier (T2.8).
 *
 * Not copied from Vitest: its wrappers for `URL` and `Blob`/`FormData` interop between Node's
 * `fetch` and jsdom's `Blob`; a jsdom `Blob` is not accepted as a `fetch` body here.
 * @public
 */
export const jsdomEnvironment: Environment<'jsdom', JsdomSetupOptions> = {
  name: 'jsdom',
  realms: ['worker'],
  async prepare(): Promise<JsdomModule> {
    try {
      const jsdom = await import('jsdom')
      // `ResourceLoader` is exported by jsdom 26 to 29 only; it decides how a user agent is set.
      const { ResourceLoader } = jsdom as {
        readonly ResourceLoader?: JsdomModule['ResourceLoader']
      }
      return {
        JSDOM: jsdom.JSDOM,
        VirtualConsole: jsdom.VirtualConsole,
        ...(ResourceLoader === undefined ? {} : { ResourceLoader }),
      }
    } catch (cause) {
      throw new JsdomEnvironmentError(
        'ENV_JSDOM_NOT_INSTALLED',
        "The jsdom environment needs the 'jsdom' package (version 26 to 31): install it as a dev dependency.",
        { cause },
      )
    }
  },
  setup(context, prepared): EnvironmentInstance {
    if (context.realm !== 'worker') {
      throw new JsdomEnvironmentError(
        'ENV_JSDOM_REALM_UNSUPPORTED',
        `The jsdom environment supports the 'worker' realm only, not '${context.realm}'. A vm-context window needs the 'realm' isolation tier, which is not built yet.`,
      )
    }
    if (!isPrepared(prepared)) {
      throw new JsdomEnvironmentError(
        'ENV_JSDOM_NOT_PREPARED',
        "The jsdom environment's setup needs what its prepare returned.",
      )
    }
    const dom = createDom(prepared, context.options, context.console)
    const win = dom.window
    const clearErrors = bridgeErrors(win)
    if (context.options.standIns === true) installStandIns(win)

    const nodeGlobals: Record<string, unknown> = globalThis as unknown as Record<string, unknown>
    const winGlobals: Record<string, unknown> = win as unknown as Record<string, unknown>
    winGlobals.Buffer = Buffer
    winGlobals.jsdom = dom
    for (const name of NODE_FILLS) {
      if (nodeGlobals[name] !== undefined && winGlobals[name] === undefined) {
        winGlobals[name] = nodeGlobals[name]
      }
    }
    for (const name of NODE_OVERRIDES) {
      if (nodeGlobals[name] !== undefined) winGlobals[name] = nodeGlobals[name]
    }

    const snapshot = snapshotProperties(globalThis)
    const populated = populateGlobal(globalThis, win, { bindFunctions: true })
    // The window's nodes and `DOMException` end in the test's own `Object` and `Error`
    // (`orchestrator.windowIntrinsics`). The classes are this window's, closed with it.
    if (context.windowIntrinsics === 'worker') {
      linkWindowRoots(globalThis, win)
      linkWindowToJSON(globalThis, win)
    }
    // After the snapshot, so the assignment goes through its wrapped setter and teardown puts the
    // worker's `process` back.
    if (context.processObject === 'per-file') globalThis.process = createFileProcess()
    return {
      global: globalThis,
      // The populated accessors say when they are read, so the worker's probe redefines none (D127).
      globalReads: populated,
      teardown(): EnvironmentTeardownReport | undefined {
        let leaked: readonly (string | symbol)[] = []
        try {
          clearErrors()
          win.close()
        } finally {
          // The snapshot alone puts the global back, the populated keys included: a key the test
          // made non-configurable is reported as a leak, where `populated.restore()` would throw
          // and leave `window`, `self`, `top` and `parent` on the global unreported (D22).
          leaked = snapshot.restore()
        }
        return leakReport(leaked)
      },
    }
  },
}
