import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { neutralPolicy } from '@provino/policy'
import type { JestHost } from '@provino/transform'
import type { TransformRequest } from '@provino/types'
import { afterEach, beforeEach, describe, expect, it } from 'provino'
import { createProjectLoader } from '../project.ts'
import { installSourceMappedStacks } from '../stacks.ts'
import { outsideTestRealm } from './outer-realm.ts'

const request = { filename: '/p/a.js', source: '' } as unknown as TransformRequest

function fakeHost(onCall: () => void): JestHost {
  return {
    handles: () => true,
    transform: () => {
      onCall()
      return {
        code: '',
        map: null,
        transformerCacheKey: null,
        canInstrument: false,
        checksMockFactories: false,
      }
    },
    transformAsync: async () => {
      await Promise.resolve()
      onCall()
      return {
        code: '',
        map: null,
        transformerCacheKey: null,
        canInstrument: false,
        checksMockFactories: false,
      }
    },
    cacheKey: () => {
      onCall()
      return 'k'
    },
    cacheKeyAsync: async () => {
      onCall()
      return 'k'
    },
    fingerprint: 'f',
    hoistedMarkers: ['m'],
  }
}

describe('outsideTestRealm', () => {
  let formatter: PropertyDescriptor | undefined
  let limit: PropertyDescriptor | undefined
  beforeEach(() => {
    formatter = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
    limit = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')
  })
  afterEach(() => {
    if (formatter === undefined) Reflect.deleteProperty(Error, 'prepareStackTrace')
    else Object.defineProperty(Error, 'prepareStackTrace', formatter)
    if (limit === undefined) Reflect.deleteProperty(Error, 'stackTraceLimit')
    else Object.defineProperty(Error, 'stackTraceLimit', limit)
  })

  it('puts back the formatter and the limit a transformer wrote as it loaded', async () => {
    const own = (): string => 'own'
    Error.prepareStackTrace = own
    Error.stackTraceLimit = 42
    const host = await outsideTestRealm(async () => {
      Error.prepareStackTrace = () => 'the transformer'
      Error.stackTraceLimit = 3
      return fakeHost(() => {})
    })
    expect(Error.prepareStackTrace).toBe(own)
    expect(Error.stackTraceLimit).toBe(42)
    expect(host.fingerprint).toBe('f')
    expect(host.hoistedMarkers).toEqual(['m'])
  })

  it('puts back the formatter a transformer wrote through the worker’s source-mapped formatter', async () => {
    const uninstall = installSourceMappedStacks({ getSourceMap: () => null })
    try {
      const installed = Error.prepareStackTrace
      await outsideTestRealm(async () => {
        Error.prepareStackTrace = () => 'the transformer'
        return fakeHost(() => {})
      })
      expect(Error.prepareStackTrace).toBe(installed)
      expect(new Error('x').stack?.split('\n')[0]).toBe('Error: x')
    } finally {
      uninstall()
    }
  })

  it('removes a formatter written as it loaded where there was none', async () => {
    Reflect.deleteProperty(Error, 'prepareStackTrace')
    await outsideTestRealm(async () => {
      Error.prepareStackTrace = () => 'the transformer'
      return fakeHost(() => {})
    })
    expect(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')).toBeUndefined()
  })

  it('puts things back when the load throws', async () => {
    Error.stackTraceLimit = 42
    await expect(
      outsideTestRealm(async () => {
        Error.stackTraceLimit = 3
        throw new Error('no transformer')
      }),
    ).rejects.toThrow('no transformer')
    expect(Error.stackTraceLimit).toBe(42)
  })

  it('keeps the limit across every call, sync and async, and lets a formatter written in one through', async () => {
    Error.stackTraceLimit = 42
    const written = (): string => 'at a transform'
    const host = await outsideTestRealm(async () =>
      fakeHost(() => {
        Error.stackTraceLimit = 3
        Error.prepareStackTrace = written
      }),
    )
    host.transform(request, null)
    expect(Error.stackTraceLimit).toBe(42)
    expect(Error.prepareStackTrace).toBe(written)
    await host.transformAsync(request, null)
    expect(Error.stackTraceLimit).toBe(42)
    expect(host.cacheKey(request)).toBe('k')
    expect(await host.cacheKeyAsync(request)).toBe('k')
    expect(Error.stackTraceLimit).toBe(42)
  })

  it('leaves a limit the call did not change, even one set between calls', async () => {
    const host = await outsideTestRealm(async () => fakeHost(() => {}))
    Error.stackTraceLimit = 7
    host.transform(request, null)
    expect(Error.stackTraceLimit).toBe(7)
  })
})

it('the worker’s project loader keeps a formatter its transformer set as it loaded out of the stacks', async () => {
  const before = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-outer-realm-')))
  writeFileSync(
    join(root, 't.cjs'),
    "Error.prepareStackTrace = () => 'from the transformer'\nmodule.exports = { process: (source) => ({ code: source }) }\n",
  )
  try {
    await createProjectLoader(
      root,
      {
        hoist: null,
        moduleScope: [],
        extensions: ['.js'],
        conditions: ['node'],
        tsconfig: false,
        mappers: [],
        typescript: 'oxc',
        transform: {
          rules: [
            {
              pattern: '\\.js$',
              transformer: { module: join(root, 't.cjs'), export: 'default' },
              options: {},
            },
          ],
          ignorePatterns: [],
          config: {},
          hoistedMarkers: [],
        },
      },
      neutralPolicy.module,
    )
    expect(new Error('x').stack).not.toContain('from the transformer')
  } finally {
    if (before === undefined) Reflect.deleteProperty(Error, 'prepareStackTrace')
    else Object.defineProperty(Error, 'prepareStackTrace', before)
    rmSync(root, { recursive: true, force: true })
  }
})
