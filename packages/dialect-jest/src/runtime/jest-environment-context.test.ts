// The adapter's realm `context` path, the only one it has. Each Jest environment package runs
// through it unchanged in a child process (`internal/environment-smoke.ts`): the file's global is
// the class's own context, a DOM write reads back, the worker's global is neither populated nor
// restored, and a class with no `getVmContext` fails the file with Jest's text. Set up for the
// worker's realm, the adapter refuses with `JEST_ENVIRONMENT_NEEDS_REALM`.
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'provino'
import { setupContext } from './internal/setup-context.ts'
import { fromJestEnvironment, jestEnvironment } from './jest-environment.ts'

const run = promisify(execFile)
const require = createRequire(import.meta.url)
const SMOKE = fileURLToPath(new URL('./internal/environment-smoke.ts', import.meta.url))

interface Smoke {
  readonly observed: {
    readonly document: string
    readonly dom: string | null
    readonly href: string | null
    readonly smokeGlobal: unknown
    readonly edgeRuntime: string
    readonly instanceGlobalIsWorker: boolean
    readonly contextHoldsGlobal: boolean
    readonly consoleIsFiles: boolean
    readonly workerHasDocument: boolean
    readonly processIsCopy: boolean
  }
  readonly report: unknown
  readonly leaked: readonly string[]
  readonly missing: readonly string[]
}

async function smoke(entry: string, options: object = {}): Promise<Smoke> {
  const { stdout } = await run(
    process.execPath,
    ['--conditions=provino-source', SMOKE, entry, JSON.stringify(options)],
    { timeout: 60_000 },
  )
  return JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Smoke
}

/**
 * graceful-fs's queue is a process singleton a package defines once and never removes, and
 * jest-environment-node 30.5.2's constructor puts its deletion-mode symbol on the worker's own
 * global (`initializeGarbageCollectionUtils(globalThis, ...)`, `build/index.js` L107), as it does on
 * the runner's in Jest.
 */
const isOwnLeak = (key: string): boolean =>
  key !== 'Symbol(graceful-fs.queue)' && key !== 'Symbol($$jest-deletion-mode)'

describe('the adapter at the realm tier', () => {
  const packages = [
    ['jest-environment-jsdom (30.x)', 'jest-environment-jsdom', true],
    ['jest-environment-jsdom 29.7', 'jest-environment-jsdom-29', true],
    ['jest-fixed-jsdom', 'jest-fixed-jsdom', true],
    ['jest-environment-node', 'jest-environment-node', false],
    ['@edge-runtime/jest-environment', '@edge-runtime/jest-environment', false],
  ] as const
  for (const [title, name, isWindow] of packages) {
    it(`${title}: the file runs in the class's context and the worker's global is untouched`, async () => {
      const result = await smoke(require.resolve(name))
      const { observed } = result
      expect(observed.instanceGlobalIsWorker).toBe(false)
      expect(observed.contextHoldsGlobal).toBe(true)
      expect(observed.workerHasDocument).toBe(false)
      // The edge environment reads `globals` from the top level of its config, not the project's.
      expect(observed.smokeGlobal).toBe(name === '@edge-runtime/jest-environment' ? null : 1)
      expect(observed.consoleIsFiles).toBe(true)
      expect(observed.processIsCopy).toBe(true)
      expect(observed.document).toBe(isWindow ? 'object' : 'undefined')
      expect(observed.dom).toBe(isWindow ? 'hello' : null)
      expect(result.leaked.filter(isOwnLeak)).toEqual([])
      expect(result.missing).toEqual([])
      expect(result.report).toBeNull()
    })
  }

  it('testEnvironmentOptions reach the class (jsdom `url`)', async () => {
    const result = await smoke(require.resolve('jest-environment-jsdom'), {
      url: 'http://example.test/page',
    })
    expect(result.observed.href).toBe('http://example.test/page')
  })

  it("lists only the realm 'context', so no tier but realm takes it", () => {
    expect(jestEnvironment.realms).toEqual(['context'])
    expect(fromJestEnvironment(class {} as never).realms).toEqual(['context'])
  })

  it("refuses a setup for the worker's realm with JEST_ENVIRONMENT_NEEDS_REALM, building no class", async () => {
    let built = 0
    class Counted {
      readonly global = {}
      constructor() {
        built += 1
      }
      async setup(): Promise<void> {}
      async teardown(): Promise<void> {}
    }
    const environment = fromJestEnvironment(Counted as never)
    const context = setupContext('worker.test.js', {}, 'worker')
    await expect(Promise.resolve(environment.setup(context, undefined))).rejects.toMatchObject({
      code: 'JEST_ENVIRONMENT_NEEDS_REALM',
      message: expect.stringContaining("the realm 'context' (the isolation tier 'realm')"),
    })
    expect(built).toBe(0)
  })

  it("a class without getVmContext fails the file with Jest's text, naming the environment's module", async () => {
    class NoContext {
      readonly global = {}
      async setup(): Promise<void> {}
      async teardown(): Promise<void> {}
    }
    const module = '/project/env-no-context.js'
    const environment = fromJestEnvironment(NoContext as never, { testEnvironment: module })
    const context = setupContext('no-context.test.js', {}, 'context')
    await expect(Promise.resolve(environment.setup(context, undefined))).rejects.toThrow(
      `Test environment found at "${module}" does not export a "getVmContext" method, which is mandatory from Jest 27. This method is a replacement for "runScript".`,
    )
  })

  it("a class that throws in setup is torn down and its error is the file's", async () => {
    const calls: string[] = []
    class Throws {
      readonly global = {}
      getVmContext(): null {
        return null
      }
      async setup(): Promise<void> {
        calls.push('setup')
        throw new Error('setup failed')
      }
      async teardown(): Promise<void> {
        calls.push('teardown')
      }
    }
    const environment = fromJestEnvironment(Throws as never)
    const context = setupContext('throws.test.js', {}, 'context')
    await expect(Promise.resolve(environment.setup(context, undefined))).rejects.toThrow(
      'setup failed',
    )
    expect(calls).toEqual(['setup', 'teardown'])
  })

  it("a class that logs through this.global.console in setup() writes to the file's console, as jest-runner sets it first", async () => {
    const lines: string[] = []
    const fileConsole = { log: (line: string) => lines.push(line) } as unknown as Console
    class LogsInSetup {
      readonly global: { console?: Console } = {}
      readonly context = {}
      getVmContext(): object {
        return this.context
      }
      async setup(): Promise<void> {
        this.global.console?.log('set up')
      }
      async teardown(): Promise<void> {}
    }
    const environment = fromJestEnvironment(LogsInSetup as never)
    const context = { ...setupContext('logs.test.js', {}, 'context'), console: fileConsole }
    const instance = await environment.setup(context, undefined)
    expect(lines).toEqual(['set up'])
    expect(Reflect.get(instance.global, 'console')).toBe(fileConsole)
    await instance.teardown()
  })
})
