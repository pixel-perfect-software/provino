import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext } from 'node:vm'
import type { CoordinatorLoader } from '@provino/loader'
import type { Environment, EnvironmentPrepareContext, EnvironmentRef } from '@provino/types'
import { describe, expect, it } from 'provino'
import { WorkerError } from '../../errors.ts'
import {
  docblockEnvironmentError,
  importEnvironment,
  prepareEnvironment,
  projectModules,
  setupEnvironment,
} from './environment.ts'

/** A prepare context whose loads fail: the environments here load nothing of a project. */
const noModules: EnvironmentPrepareContext = {
  importProjectModule: (path) => Promise.reject(new Error(`unexpected load of ${path}`)),
}

/** A `data:` module exporting `source`'s declarations, so a test needs no file for an environment. */
const ref = (
  source: string,
  name = 'env',
  options: EnvironmentRef['options'] = {},
): EnvironmentRef => ({
  module: `data:text/javascript,${encodeURIComponent(source)}`,
  export: name,
  options,
})

const good =
  'export const env = { name: "e", realms: ["worker"], setup: () => ({ global: {}, teardown() {} }) }'

const rejects = (promise: Promise<unknown>) =>
  assert.rejects(
    promise,
    (error: unknown) => error instanceof WorkerError && error.code === 'ORCH_BAD_ENVIRONMENT',
  )

describe('importEnvironment', () => {
  it('reads the export the ref names', async () => {
    const environment = await importEnvironment(ref(good), 'worker')
    assert.equal(environment.name, 'e')
  })

  it('refuses a module that cannot be imported, with the cause', async () => {
    await assert.rejects(
      importEnvironment(ref('throw new Error("boom")'), 'worker'),
      (error: unknown) => {
        assert.ok(error instanceof WorkerError && error.code === 'ORCH_BAD_ENVIRONMENT')
        assert.equal((error.cause as Error).message, 'boom')
        return true
      },
    )
  })

  it('refuses an export that is missing or not an environment', async () => {
    await rejects(importEnvironment(ref(good, 'other'), 'worker'))
    await rejects(importEnvironment(ref('export const env = 3'), 'worker'))
    await rejects(
      importEnvironment(ref('export const env = { name: "e", realms: ["worker"] }'), 'worker'),
    )
    await rejects(
      importEnvironment(
        ref('export const env = { name: 1, realms: ["worker"], setup() {} }'),
        'worker',
      ),
    )
    await rejects(
      importEnvironment(
        ref('export const env = { name: "e", realms: "worker", setup() {} }'),
        'worker',
      ),
    )
    await rejects(
      importEnvironment(
        ref('export const env = { name: "e", realms: ["worker"], setup() {}, prepare: 1 }'),
        'worker',
      ),
    )
  })

  it('refuses an environment without the worker realm', async () => {
    await rejects(
      importEnvironment(
        ref('export const env = { name: "e", realms: ["context"], setup() {} }'),
        'worker',
      ),
    )
  })
})

describe('the realm an environment is needed in', () => {
  const contextOnly = 'export const env = { name: "e", realms: ["context"], setup() {} }'

  it('takes a context environment for the realm tier, naming both realms otherwise', async () => {
    assert.equal((await importEnvironment(ref(contextOnly), 'context')).name, 'e')
    await assert.rejects(
      importEnvironment(ref(good), 'context'),
      (error: unknown) =>
        error instanceof WorkerError &&
        error.code === 'ORCH_BAD_ENVIRONMENT' &&
        error.message.includes('["worker"]') &&
        error.message.includes("'context'") &&
        error.message.includes("'realm'"),
    )
  })

  it('prepares and sets up with the realm it is given', async () => {
    const seen: string[] = []
    const loaded = await prepareEnvironment(ref(contextOnly), noModules, 'context')
    const environment = {
      name: 'e',
      realms: ['context'],
      setup(context) {
        seen.push(context.realm)
        return { global: globalThis, context: createContext(), teardown() {} }
      },
    } satisfies Environment<string, EnvironmentRef['options']>
    const setup = {
      scope: 'file',
      testPath: '/t.ts',
      pragmas: {},
      console,
      signal: new AbortController().signal,
    } as const
    await setupEnvironment({ ...loaded, environment }, setup)
    assert.deepEqual(seen, ['context'])
  })

  it('refuses a context instance without a context, after tearing it down', async () => {
    let tornDown = 0
    const loaded = {
      environment: {
        name: 'e',
        realms: ['context'],
        setup: () => ({
          global: globalThis,
          teardown() {
            tornDown++
          },
        }),
      } satisfies Environment<string, EnvironmentRef['options']>,
      options: {},
      prepared: undefined,
      realm: 'context',
    } as const
    await assert.rejects(
      setupEnvironment(loaded, {
        scope: 'file',
        testPath: '/t.ts',
        pragmas: {},
        console,
        signal: new AbortController().signal,
      }),
      (error: unknown) =>
        error instanceof WorkerError &&
        error.code === 'ORCH_BAD_ENVIRONMENT' &&
        error.message.includes('without a vm context'),
    )
    // The instance is dropped: what its setup made (a window, its timers) would outlive the file.
    assert.equal(tornDown, 1)
  })

  it('refuses a context instance without a context with its teardown error as the cause', async () => {
    const failed = new Error('teardown failed')
    const loaded = {
      environment: {
        name: 'e',
        realms: ['context'],
        setup: () => ({
          global: globalThis,
          teardown() {
            throw failed
          },
        }),
      } satisfies Environment<string, EnvironmentRef['options']>,
      options: {},
      prepared: undefined,
      realm: 'context',
    } as const
    await assert.rejects(
      setupEnvironment(loaded, {
        scope: 'file',
        testPath: '/t.ts',
        pragmas: {},
        console,
        signal: new AbortController().signal,
      }),
      (error: unknown) =>
        error instanceof WorkerError &&
        error.code === 'ORCH_BAD_ENVIRONMENT' &&
        error.cause === failed,
    )
  })
})

describe('prepareEnvironment and setupEnvironment', () => {
  it('calls prepare once with the options, and passes its result to every setup', async () => {
    const calls: string[] = []
    const loaded = {
      environment: {
        name: 'e',
        realms: ['worker'],
        prepare(options) {
          calls.push(`prepare ${JSON.stringify(options)}`)
          return { token: 1 }
        },
        setup(context, prepared) {
          calls.push(`setup ${context.scope} ${context.realm} ${JSON.stringify(prepared)}`)
          return { global: globalThis, teardown() {} }
        },
      } satisfies Environment<string, EnvironmentRef['options']>,
      options: { a: 1 },
      prepared: { token: 1 },
      realm: 'worker',
    } as const
    const context = {
      scope: 'file',
      testPath: '/t.ts',
      pragmas: {},
      console,
      signal: new AbortController().signal,
    } as const
    await setupEnvironment(loaded, context)
    await setupEnvironment(loaded, { ...context, scope: 'worker' })
    assert.deepEqual(calls, ['setup file worker {"token":1}', 'setup worker worker {"token":1}'])
  })

  it('awaits an async prepare, and an environment without one prepares to undefined', async () => {
    const withPrepare = await prepareEnvironment(
      ref(
        'export const env = { name: "e", realms: ["worker"], setup() {}, prepare: async (o) => o.n }',
        'env',
        { n: 7 },
      ),
      noModules,
      'worker',
    )
    assert.equal(withPrepare.prepared, 7)
    assert.deepEqual(withPrepare.options, { n: 7 })
    assert.equal((await prepareEnvironment(ref(good), noModules, 'worker')).prepared, undefined)
  })

  it('hands prepare the context to load project modules with', async () => {
    const context: EnvironmentPrepareContext = {
      importProjectModule: async (path) => `loaded ${path}`,
    }
    const prepared = await prepareEnvironment(
      ref(
        'export const env = { name: "e", realms: ["worker"], setup() {}, prepare: (o, c) => c.importProjectModule("/p/env.js") }',
      ),
      context,
      'worker',
    )
    assert.equal(prepared.prepared, 'loaded /p/env.js')
  })

  it('refuses an instance without a global object or a teardown', async () => {
    const context = {
      scope: 'file',
      testPath: '/t.ts',
      pragmas: {},
      console,
      signal: new AbortController().signal,
    } as const
    for (const instance of [
      undefined,
      {},
      { global: {} },
      { global: null, teardown() {} },
      { teardown() {} },
    ]) {
      const loaded = {
        environment: {
          name: 'e',
          realms: ['worker'],
          setup: () => instance,
        } as unknown as Environment<string, EnvironmentRef['options']>,
        options: {},
        prepared: undefined,
        realm: 'worker',
      } as const
      await rejects(setupEnvironment(loaded, context))
    }
  })

  it('tears down an instance it refuses when it has a teardown', async () => {
    let tornDown = 0
    const loaded = {
      environment: {
        name: 'e',
        realms: ['worker'],
        setup: () => ({
          global: null,
          teardown() {
            tornDown++
          },
        }),
      } as unknown as Environment<string, EnvironmentRef['options']>,
      options: {},
      prepared: undefined,
      realm: 'worker',
    } as const
    await rejects(
      setupEnvironment(loaded, {
        scope: 'file',
        testPath: '/t.ts',
        pragmas: {},
        console,
        signal: new AbortController().signal,
      }),
    )
    assert.equal(tornDown, 1)
  })
})

describe('projectModules', () => {
  /** A coordinator loader that records what it is asked for. */
  function fakeLoader(calls: string[]): CoordinatorLoader {
    const loader: CoordinatorLoader = {
      import: async <T>(path: string) => {
        calls.push(`import ${path}`)
        return { default: path } as T
      },
      transformForCoverage: () => ({ code: '', map: null }),
      resolveDependency: () => undefined,
      invalidateResolution: () => undefined,
      dispose: () => {
        calls.push('dispose')
      },
      [Symbol.dispose]: () => {
        loader.dispose()
      },
    }
    return loader
  }

  it('makes the loader on the first project module, once, and disposes it', async () => {
    const calls: string[] = []
    let opened = 0
    const modules = projectModules(async () => {
      opened += 1
      return fakeLoader(calls)
    })
    assert.deepEqual(await modules.importProjectModule('/p/env.js'), { default: '/p/env.js' })
    await modules.importProjectModule('/p/other-env.js')
    await modules.dispose()
    assert.equal(opened, 1)
    assert.deepEqual(calls, ['import /p/env.js', 'import /p/other-env.js', 'dispose'])
  })

  it('imports a file under node_modules with Node and makes no loader', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'provino-env-modules-'))
    try {
      const file = join(dir, 'node_modules', 'pkg', 'env.mjs')
      await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true })
      await writeFile(file, 'export default "native"\n')
      const modules = projectModules(() => Promise.reject(new Error('no loader expected')))
      const namespace = (await modules.importProjectModule(file)) as { default: unknown }
      assert.equal(namespace.default, 'native')
      await modules.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('imports an .mjs file with Node and makes no loader, so its stack frames are its own lines', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'provino-env-modules-'))
    try {
      const file = join(dir, 'env.mjs')
      // The throw is on line 5: a module-runner rewrite would move it below the hoisted import.
      await writeFile(
        file,
        "import { sep } from 'node:path'\n\nexport const separator = sep\nexport function fail() {\n  throw new Error('env failed')\n}\n",
      )
      const modules = projectModules(() => Promise.reject(new Error('no loader expected')))
      const namespace = (await modules.importProjectModule(file)) as { fail: () => void }
      let stack = ''
      try {
        namespace.fail()
      } catch (error) {
        stack = (error as Error).stack ?? ''
      }
      expect(stack).toContain(`${file}:5:9`)
      await modules.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses a path that is not absolute', async () => {
    const modules = projectModules(() => Promise.reject(new Error('no loader expected')))
    await rejects(modules.importProjectModule('./env.js'))
  })

  it('rejects the load when the loader fails to open, and disposes without throwing', async () => {
    const modules = projectModules(() => Promise.reject(new Error('no transform')))
    await assert.rejects(modules.importProjectModule('/p/env.js'), /no transform/)
    await modules.dispose()
  })
})

describe('the error for a docblock environment', () => {
  const contextOnly = 'export const env = { name: "e", realms: ["context"], setup() {} }'
  const failure = async (source: string, realm: 'worker' | 'context'): Promise<WorkerError> => {
    try {
      await importEnvironment(ref(source), realm)
    } catch (error) {
      if (error instanceof WorkerError) return error
    }
    throw new Error('expected a WorkerError')
  }

  it('words a realm mismatch with the file, the name and the tier, once', async () => {
    const error = await failure(contextOnly, 'worker')
    const wrapped = docblockEnvironmentError('/t/a.test.ts', 'node', 'registry', error)
    assert.equal(wrapped.code, 'ORCH_BAD_ENVIRONMENT')
    assert.equal(wrapped.cause, error)
    assert.ok(
      wrapped.message.startsWith('/t/a.test.ts asks for the environment "node" in its docblock'),
    )
    assert.ok(wrapped.message.includes("isolation tier 'registry'"))
    assert.equal(wrapped.message.split('nvironment ').length - 1, 1)
  })

  it('keeps the message of any other failure, naming the file, with the cause', async () => {
    const error = await failure('throw new Error("boom")', 'worker')
    const wrapped = docblockEnvironmentError('/t/a.test.ts', 'node', 'registry', error)
    assert.equal(wrapped.message, `/t/a.test.ts: ${error.message}`)
    assert.ok(!wrapped.message.includes('asks for'))
    assert.equal(wrapped.cause, error)
    assert.equal((wrapped.cause as Error).cause instanceof Error, true)
  })
})
