// A test environment that records its calls. Like the real node environment it runs in the
// worker's own realm and, at teardown, deletes the globals added since `setup`. It writes to
// `globalThis.__trace` when a test has set one (inline workers share the test's process), keeps the
// `signal` each `setup` received in `globalThis.__signals` when a test has set that, and its
// options steer failures: `failPrepare` (the worker's start fails), `failSetup` and `failTeardown`.
// `leak: 'a,b'` makes `teardown` report
// those keys as globals it could not remove (D22), without actually leaving anything behind.
// `slowTeardown` makes it end later, after a macrotask and a file system round trip, as a teardown
// that does real I/O would. `prepareGlobal: 'name'` makes `prepare` define that global. `window: true`
// puts a `document` on the global for the file, so the worker takes the file for a window's.
import { stat } from 'node:fs/promises'
import { setImmediate as macrotask } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { MATCHERS_SLOT } from '@provino/expect'
import type { Environment, LifecycleEvent } from '@provino/types'

type Traced = typeof globalThis & { __trace?: string[]; __signals?: AbortSignal[] }

/** Adds `step` to the test's trace, if there is one. */
export function trace(step: string): void {
  ;(globalThis as Traced).__trace?.push(step)
}

/** The matcher names the global slot holds right now. */
export function slotMatchers(): string {
  const slot = Reflect.get(globalThis, MATCHERS_SLOT) as { matchers: object } | undefined
  return Object.keys(slot?.matchers ?? {}).join('+')
}

export const recordingEnvironment: Environment<
  'recording',
  { readonly [key: string]: string | number | boolean }
> = {
  name: 'recording',
  realms: ['worker'],
  prepare(options) {
    trace(`env:prepare ${JSON.stringify(options)}`)
    if (options.failPrepare === true) throw new Error('prepare failed')
    // A worker-wide global `prepare` installs once, as a wrapper an environment's `prepare` puts on
    // a timer function is.
    if (typeof options.prepareGlobal === 'string') {
      Reflect.set(globalThis, options.prepareGlobal, () => 'installed by prepare')
    }
    return { prepared: true }
  },
  setup(context, prepared) {
    trace(
      `env:setup ${context.scope} ${context.testPath.split('/').at(-1)} ${JSON.stringify(prepared)}`,
    )
    ;(globalThis as Traced).__signals?.push(context.signal)
    if (context.options.failSetup === true) throw new Error('setup failed')
    const before = new Set(Reflect.ownKeys(globalThis))
    if (context.options.window === true) Reflect.set(globalThis, 'document', {})
    return {
      global: globalThis,
      // With `listen: true` the instance traces the lifecycle events it gets (`event:<type>`, and
      // the test's name for a test's own).
      ...(context.options.listen === true
        ? {
            onTestEvent(event: LifecycleEvent) {
              const ref =
                'ref' in event && event.type.startsWith('test-') ? ` ${event.ref.name}` : ''
              trace(`event:${event.type}${ref}`)
            },
          }
        : {}),
      teardown() {
        trace(`env:teardown matchers=${slotMatchers()}`)
        const finish = () => {
          for (const key of Reflect.ownKeys(globalThis)) {
            if (!before.has(key)) Reflect.deleteProperty(globalThis, key)
          }
          if (context.options.failTeardown === true) throw new Error('teardown failed')
          // D22: like the node environment, report what it could not restore instead of throwing.
          const leak = context.options.leak
          return typeof leak === 'string' ? { leakedGlobals: leak.split(',') } : undefined
        }
        if (context.options.slowTeardown !== true) return finish()
        return (async () => {
          await macrotask()
          await stat(fileURLToPath(import.meta.url))
          trace('env:teardown ended')
          return finish()
        })()
      },
    }
  },
}

/** Not an environment: the worker must refuse it. */
export const notAnEnvironment: { readonly name: string; readonly realms: readonly string[] } = {
  name: 'broken',
  realms: ['worker'],
}

/** An environment for the `realm` tier only: the worker must refuse it. */
export const contextOnlyEnvironment: Environment<'context-only', Record<string, never>> = {
  name: 'context-only',
  realms: ['context'],
  setup() {
    throw new Error('never set up')
  },
}
