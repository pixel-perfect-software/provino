import { neutralPolicy } from '@provino/policy'
import type { HostedSource, JestHost } from '@provino/transform'
import type { TransformRequest } from '@provino/types'
import { afterEach, beforeEach, describe, expect, it } from 'provino'
import { createProjectLoader } from '../project.ts'
import { installSourceMappedStacks } from '../stacks.ts'
import {
  inRunnerRealm,
  inRunnerRealmLoad,
  outsideTestRealm,
  outsideTestRealmLoad,
  resetTransformerStackFormatter,
} from './outer-realm.ts'
import { writeTree } from './test-support.ts'

const request = { filename: '/p/a.js', source: '' } as unknown as TransformRequest

const SOURCE: HostedSource = {
  code: '',
  map: null,
  transformerCacheKey: null,
  canInstrument: false,
  checksMockFactories: false,
}

function fakeHost(onCall: () => void): JestHost {
  return {
    handles: () => true,
    transform: () => {
      onCall()
      return SOURCE
    },
    transformAsync: async () => {
      await Promise.resolve()
      onCall()
      return SOURCE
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
    forget: () => {},
  }
}

/** A formatter, as a transformer writes one. */
const transformers = (): string => 'the transformer'

let formatter: PropertyDescriptor | undefined
let formatterValue: typeof Error.prepareStackTrace | undefined
let limit: PropertyDescriptor | undefined
beforeEach(() => {
  formatter = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
  formatterValue = Error.prepareStackTrace
  limit = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')
})
afterEach(() => {
  if (formatter === undefined) Reflect.deleteProperty(Error, 'prepareStackTrace')
  else {
    Object.defineProperty(Error, 'prepareStackTrace', formatter)
    // The worker's formatter is an accessor: its descriptor does not hold the value behind it.
    Reflect.set(Error, 'prepareStackTrace', formatterValue)
  }
  if (limit === undefined) Reflect.deleteProperty(Error, 'stackTraceLimit')
  else Object.defineProperty(Error, 'stackTraceLimit', limit)
})

describe('outsideTestRealm', () => {
  it('puts back the formatter and the limit a transformer wrote as it loaded', async () => {
    const own = (): string => 'own'
    Error.prepareStackTrace = own
    Error.stackTraceLimit = 42
    const host = await outsideTestRealm(async () => {
      Error.prepareStackTrace = transformers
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
        Error.prepareStackTrace = transformers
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
      Error.prepareStackTrace = transformers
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
    const host = await outsideTestRealm(async () =>
      fakeHost(() => {
        Error.stackTraceLimit = 3
        Error.prepareStackTrace = transformers
      }),
    )
    host.transform(request, null)
    expect(Error.stackTraceLimit).toBe(42)
    expect(Error.prepareStackTrace).toBe(transformers)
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

  it('puts back what a runner realm’s load wrote earlier in the process, when nothing changed it since', async () => {
    const own = (): string => 'own'
    Error.prepareStackTrace = own
    await inRunnerRealm(async () => {
      Error.prepareStackTrace = transformers
      return fakeHost(() => {})
    })
    expect(Error.prepareStackTrace).toBe(transformers)
    await outsideTestRealm(async () => fakeHost(() => {}))
    expect(Error.prepareStackTrace).toBe(own)
  })

  it('leaves what was written over a runner realm’s write', async () => {
    await inRunnerRealm(async () => {
      Error.prepareStackTrace = transformers
      return fakeHost(() => {})
    })
    const later = (): string => 'later'
    Error.prepareStackTrace = later
    await outsideTestRealm(async () => fakeHost(() => {}))
    expect(Error.prepareStackTrace).toBe(later)
  })
})

describe('a transformer loaded lazily, at its first miss', () => {
  it('outsideTestRealmLoad puts back what the load wrote and returns its value', () => {
    const own = (): string => 'own'
    Error.prepareStackTrace = own
    Error.stackTraceLimit = 42
    const loaded = outsideTestRealmLoad(() => {
      Error.prepareStackTrace = transformers
      Error.stackTraceLimit = 3
      return 'loaded'
    })
    expect(loaded).toBe('loaded')
    expect(Error.prepareStackTrace).toBe(own)
    expect(Error.stackTraceLimit).toBe(42)
  })

  it('outsideTestRealmLoad puts things back when the load throws', () => {
    Error.stackTraceLimit = 42
    expect(() =>
      outsideTestRealmLoad(() => {
        Error.stackTraceLimit = 3
        throw new Error('no transformer')
      }),
    ).toThrow('no transformer')
    expect(Error.stackTraceLimit).toBe(42)
  })

  it('inRunnerRealmLoad changes nothing, and a later test-realm load puts the write back', () => {
    const own = (): string => 'own'
    Error.prepareStackTrace = own
    inRunnerRealmLoad(() => {
      Error.prepareStackTrace = transformers
    })
    expect(Error.prepareStackTrace).toBe(transformers)
    outsideTestRealmLoad(() => 'next')
    expect(Error.prepareStackTrace).toBe(own)
  })

  it('a formatter written at the first transform, after the lazy load, is noted for the worker', async () => {
    const worker = (): string => 'worker'
    Error.prepareStackTrace = worker
    const host = await outsideTestRealm(async () =>
      fakeHost(() => {
        Error.prepareStackTrace = transformers
      }),
    )
    host.transform(request, 'k')
    expect(Error.prepareStackTrace).toBe(transformers)
    resetTransformerStackFormatter(worker)
    expect(Error.prepareStackTrace).toBe(worker)
  })

  it('the host the loader keeps carries the forget of the host it wraps', async () => {
    let forgotten: readonly string[] = []
    const inner: JestHost = {
      ...fakeHost(() => {}),
      forget: (paths) => {
        forgotten = paths
      },
    }
    const host = await outsideTestRealm(async () => inner)
    host.forget(['/a.ts'])
    expect(forgotten).toEqual(['/a.ts'])
  })
})

describe('resetTransformerStackFormatter', () => {
  it('puts the installed formatter back over one a transformer wrote at a transform', async () => {
    const installed = (): string => 'installed'
    Error.prepareStackTrace = installed
    const host = await outsideTestRealm(async () =>
      fakeHost(() => {
        Error.prepareStackTrace = transformers
      }),
    )
    host.transform(request, null)
    expect(Error.prepareStackTrace).toBe(transformers)
    resetTransformerStackFormatter(installed)
    expect(Error.prepareStackTrace).toBe(installed)
  })

  it('leaves a formatter a setup file or a test wrote itself', () => {
    const own = (): string => 'own'
    Error.prepareStackTrace = own
    resetTransformerStackFormatter((): string => 'installed')
    expect(Error.prepareStackTrace).toBe(own)
  })
})

it('the worker’s project loader keeps a formatter its transformer set as it loaded out of the stacks', async () => {
  const root = writeTree({
    't.cjs':
      "Error.prepareStackTrace = () => 'from the transformer'\nmodule.exports = { process: (source) => ({ code: source }) }\n",
  })
  const loader = await createProjectLoader(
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
            transformer: { module: `${root}/t.cjs`, export: 'default' },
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
  try {
    expect(new Error('x').stack).not.toContain('from the transformer')
  } finally {
    loader[Symbol.dispose]()
  }
})
