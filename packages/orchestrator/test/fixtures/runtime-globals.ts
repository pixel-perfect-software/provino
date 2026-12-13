// A tiny globals factory for the runtime tests: the test API from the host, plus two probes. The
// orchestrator may not depend on a dialect, so this stands in for the dialect's factory.
import type { GlobalsHost } from '@provino/types'
import { slotMatchers, trace } from './runtime-env.ts'

/** The ids `probeMocks` gave the mock registries it has seen (also: which it already wrapped). */
const mockIds = new WeakMap<object, number>()
let nextMockId = 1

type Probe = {
  [name: string]: unknown
}

export function testGlobals(host: GlobalsHost): Probe {
  trace('globals:factory')
  const api = host.api as Record<string, unknown>
  // Each realm file's global is told to the dialect before the file runs: the listener marks it.
  host.onFileRealm?.((global) => {
    Reflect.set(global, '__heardRealm', (Reflect.get(global, '__heardRealm') ?? 0) + 1)
  })
  return {
    /** The host's realm of the file running now: `'self'` when it is the caller's global. */
    // A host off the `realm` tier has no `fileRealm`: a dialect reads that as `null`, as here.
    fileRealm: (self: object): string => {
      const realm = host.fileRealm?.() ?? null
      return realm === null ? 'null' : realm === self ? 'self' : 'other'
    },
    describe: api.describe,
    it: api.it,
    test: api.test,
    beforeAll: api.beforeAll,
    afterAll: api.afterAll,
    beforeEach: api.beforeEach,
    afterEach: api.afterEach,
    expect: host.expect,
    /** The run's seed, as the host has it (`jest.getSeed()` in the Jest dialect). */
    getSeed: () => host.seed,
    /**
     * The values the coordinator provided to this worker's project under `keys` (`inject` in the
     * Vitest dialect), in that order, leaving out a key nothing provided.
     */
    provided: (keys: readonly string[]): Record<string, unknown> =>
      Object.fromEntries(
        keys.flatMap((key) => {
          const value = host.injectValue(key)
          return value === undefined ? [] : [[key, value]]
        }),
      ),
    /** One provided value, as `inject(key)` reads it. */
    inject: (key: string): unknown => host.injectValue(key),
    /** The path of the file whose registry the host serves now. */
    currentRegistryFile: () => host.registry().file,
    /**
     * Makes the running file's registry report its `dispose` (with the matchers the slot holds
     * then) to the trace, so a test can see when the worker disposes it.
     */
    probeRegistry: () => {
      const registry = host.registry()
      const dispose = registry.dispose.bind(registry)
      registry.dispose = () => {
        trace(`registry:dispose matchers=${slotMatchers()}`)
        return dispose()
      }
    },
    /**
     * Traces which mock registry the running file has (`mocks:registry <n>`, the same n for the
     * same registry) and, once per registry, when it is disposed. `probeMocks(true)` makes that
     * `dispose` throw after tracing, so a test can see the rest of the teardown still run.
     */
    probeMocks: (throws = false) => {
      const mocks = host.mocks() as { dispose(): void }
      const known = mockIds.has(mocks)
      if (!known) mockIds.set(mocks, nextMockId++)
      trace(`mocks:registry ${mockIds.get(mocks)}`)
      if (known) return
      const dispose = mocks.dispose.bind(mocks)
      mocks.dispose = () => {
        trace(`mocks:dispose ${mockIds.get(mocks)}`)
        dispose()
        if (throws) throw new Error('mock dispose failed')
      }
    },
    /**
     * Leaves a callback behind that, `ms` later and so after the file has ended, asks the host for
     * the file's registries and traces what it found (or the code it was refused with). It writes
     * to the trace the file had, which the test may have given up by then.
     */
    leaveCallback: (ms = 20) => {
      const sink = Reflect.get(globalThis, '__trace') as string[] | undefined
      setTimeout(() => {
        try {
          const registry = host.registry()
          const mocks = host.mocks() as { dispose(): void }
          mocks.dispose()
          const modules = typeof host.moduleMocks().dispose
          sink?.push(`late file=${registry.file} mocks=${typeof mocks.dispose} modules=${modules}`)
        } catch (error) {
          sink?.push(`late threw ${(error as { code?: string }).code}`)
        }
      }, ms)
    },
    /**
     * Traces the cleanup the running file's mock registry is asked for before each of its tests
     * (`mocks:between <the policy's between>`): whose `mock.between` the worker applies.
     */
    traceMockCleanup: () => {
      const mocks = host.mocks() as { beforeEach(cfg: unknown, between: unknown): void }
      const beforeEach = mocks.beforeEach.bind(mocks)
      mocks.beforeEach = (cfg, between) => {
        trace(`mocks:between ${JSON.stringify(between)}`)
        beforeEach(cfg, between)
      }
    },
    /** The mock policy the host carries, as its `defaultName`: a probe that it arrived. */
    mockPolicyName: () => host.mockPolicy.defaultName,
  }
}

/**
 * `testGlobals`, and the factory itself adds a matcher to `expect` once, the way a dialect's
 * factory may. The worker must treat that matcher as part of the baseline it restores to after
 * each file.
 */
export function extendingGlobals(host: GlobalsHost): Probe {
  const globals = testGlobals(host)
  const expectWithExtend = host.expect as {
    extend(matchers: Record<string, (received: unknown) => unknown>): void
  }
  expectWithExtend.extend({
    toBeFromFactory: (received) => ({
      pass: received === 'factory',
      message: () => `expected ${String(received)} to be "factory"`,
    }),
  })
  return globals
}
