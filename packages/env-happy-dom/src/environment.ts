// The happy-dom test environment: a fresh `GlobalWindow` per file on the worker's own global,
// fully restored afterwards. Track 8 (T8.3): happy-dom's `GlobalWindow` reuses the host's built-ins
// (so a node is an `Object` of the test's realm with no re-linking), `happyDOM.abort()` then
// `close()` cancels its timers and fetches at teardown.
import {
  createFileProcess,
  leakReport,
  populateGlobal,
  snapshotProperties,
} from '@provino/env-shared'
import type {
  Environment,
  EnvironmentInstance,
  EnvironmentOptionsMap,
  EnvironmentTeardownReport,
} from '@provino/types'
import { HappyDomEnvironmentError } from './errors.ts'

/**
 * The options of the happy-dom environment: `url` (default `http://localhost:3000`), `width`,
 * `height` and `settings` (happy-dom's own `settings` bag).
 * @public
 */
export type HappyDomEnvironmentOptions = EnvironmentOptionsMap['happy-dom']

/** What `prepare` keeps of the project's happy-dom. */
interface HappyDomModule {
  readonly GlobalWindow: new (options: Record<string, unknown>) => GlobalWindowLike
}

/** The members of a `GlobalWindow` this environment uses. */
interface GlobalWindowLike {
  readonly happyDOM: {
    abort(): Promise<void>
    close(): Promise<void>
  }
}

/** Names happy-dom lacks and Node has; copied when the window has none. */
const NODE_FILLS = ['structuredClone', 'BroadcastChannel', 'MessageChannel', 'MessagePort'] as const

/** Keys the window answers that its own names may not list; Vitest copies the same ones. */
const ADDITIONAL_KEYS = [
  'Request',
  'Response',
  'MessagePort',
  'fetch',
  'Headers',
  'AbortController',
  'AbortSignal',
  'URL',
  'URLSearchParams',
  'FormData',
] as const

function isPrepared(value: unknown): value is HappyDomModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    'GlobalWindow' in value &&
    typeof value.GlobalWindow === 'function'
  )
}

/**
 * The happy-dom test environment.
 *
 * `prepare` imports the project's `happy-dom` once per worker (a missing package is
 * `ENV_HAPPY_DOM_NOT_INSTALLED`). `setup` makes a new `GlobalWindow` from the options, puts it on
 * the worker's `globalThis` with `populateGlobal` and returns that global. `teardown` aborts the
 * window's pending work, closes it and puts the global back from a descriptor snapshot taken before
 * the window went on, so afterwards the global's property names and every original descriptor equal
 * what `setup` saw. A key it cannot restore is a warning, not a failure (decision D22).
 *
 * happy-dom ships the browser APIs jsdom lacks (`matchMedia`, `ResizeObserver`, `scrollIntoView`,
 * `animate`, client rects), so there are no stand-ins. `GlobalWindow` uses the host's own built-ins,
 * so `document.createElement('div') instanceof Object` holds whatever `windowIntrinsics` says.
 *
 * Only the `worker` realm is supported: `setup` throws `ENV_HAPPY_DOM_REALM_UNSUPPORTED` for
 * `context`, which needs the `realm` isolation tier (T2.8).
 * @public
 */
export const happyDomEnvironment: Environment<'happy-dom', HappyDomEnvironmentOptions> = {
  name: 'happy-dom',
  realms: ['worker'],
  async prepare(): Promise<HappyDomModule> {
    try {
      const { GlobalWindow } = await import('happy-dom')
      return { GlobalWindow: GlobalWindow as unknown as HappyDomModule['GlobalWindow'] }
    } catch (cause) {
      throw new HappyDomEnvironmentError(
        'ENV_HAPPY_DOM_NOT_INSTALLED',
        "The happy-dom environment needs the 'happy-dom' package (version 21): install it as a dev dependency.",
        { cause },
      )
    }
  },
  setup(context, prepared): EnvironmentInstance {
    if (context.realm !== 'worker') {
      throw new HappyDomEnvironmentError(
        'ENV_HAPPY_DOM_REALM_UNSUPPORTED',
        `The happy-dom environment supports the 'worker' realm only, not '${context.realm}'. A vm-context window needs the 'realm' isolation tier, which is not built yet.`,
      )
    }
    if (!isPrepared(prepared)) {
      throw new HappyDomEnvironmentError(
        'ENV_HAPPY_DOM_NOT_PREPARED',
        "The happy-dom environment's setup needs what its prepare returned.",
      )
    }
    const { url, width, height, settings } = context.options
    const win = new prepared.GlobalWindow({
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
      console: context.console,
      url: url ?? 'http://localhost:3000',
      // Errors in the file's own code are the runtime's to charge, not happy-dom's to capture.
      settings: { ...settings, disableErrorCapturing: true },
    })

    const nodeGlobals = globalThis as unknown as Record<string, unknown>
    const winGlobals = win as unknown as Record<string, unknown>
    for (const name of NODE_FILLS) {
      if (nodeGlobals[name] !== undefined && winGlobals[name] === undefined) {
        winGlobals[name] = nodeGlobals[name]
      }
    }

    const snapshot = snapshotProperties(globalThis)
    const populated = populateGlobal(globalThis, win, {
      bindFunctions: true,
      additionalKeys: ADDITIONAL_KEYS,
    })
    // After the snapshot, so teardown puts the worker's `process` back.
    if (context.processObject === 'per-file') globalThis.process = createFileProcess()
    return {
      global: globalThis,
      globalReads: populated,
      async teardown(): Promise<EnvironmentTeardownReport | undefined> {
        let leaked: readonly (string | symbol)[] = []
        try {
          await win.happyDOM.abort()
          await win.happyDOM.close()
        } finally {
          // The snapshot alone restores, the populated keys included (see env-jsdom, D22).
          leaked = snapshot.restore()
        }
        return leakReport(leaked)
      },
    }
  },
}
