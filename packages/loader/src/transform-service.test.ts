// The loader's side of the transform service (D305): the project's service (the transform core plus
// the resolver and the prefetch walk) and a worker-shaped loader that reads through a client.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { neutralPolicy } from '@provino/policy'
import { createPipeline, createRemoteJestHost } from '@provino/transform'
import type {
  SerializedLoaderConfig,
  TransformServiceClient,
  TransformServiceRequest,
} from '@provino/types'
import { afterAll, afterEach, describe, expect, test } from 'provino'
import { createProjectLoader, pipelineOptions } from './project.ts'
import { createProjectTransformService } from './transform-service.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function writeTree(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-service-')))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

interface Counters {
  loads: number
  order: string[]
}
function counters(): Counters {
  const found: unknown = Reflect.get(globalThis, '__serviceCounters')
  return found as Counters
}
afterEach(() => {
  Reflect.deleteProperty(globalThis, '__serviceCounters')
})

// Counts each load of the transformer (its factory) and records the files it is called for, in order.
const COUNTING = `
const counters = (globalThis.__serviceCounters ??= { loads: 0, order: [] })
module.exports = {
  createTransformer: () => {
    counters.loads++
    return {
      getCacheKey: (source, path) => 'k:' + path,
      process: (source, path) => {
        counters.order.push(path.slice(path.lastIndexOf('/') + 1))
        return { code: source }
      },
    }
  },
}
`

function config(
  root: string,
  cacheDir: string,
  extra: Partial<SerializedLoaderConfig> = {},
): SerializedLoaderConfig {
  return {
    hoist: null,
    moduleScope: [],
    extensions: ['.js', '.json'],
    conditions: ['node'],
    tsconfig: false,
    mappers: [],
    typescript: 'oxc',
    cacheDir,
    transform: {
      rules: [
        {
          pattern: '\\.js$',
          transformer: { module: join(root, 'counting.cjs'), export: 'default' },
          options: {},
        },
      ],
      ignorePatterns: ['/node_modules/'],
      config: {},
      hoistedMarkers: [],
    },
    ...extra,
  }
}

function drain(step: () => boolean): void {
  for (let guard = 0; guard < 1000 && step(); guard++) {
    // each step does one module's work
  }
}

const TREE = {
  'counting.cjs': COUNTING,
  'a.test.js': "require('./shared'); require('./only-a'); require('./data.json'); require('dep')",
  'b.test.js': "require('./shared'); require('./b/deep')",
  'shared.js': "require('./leaf')",
  'only-a.js': 'module.exports = 1',
  'leaf.js': 'module.exports = 2',
  'b/deep.js': 'module.exports = 3',
  'data.json': '{}',
  'node_modules/dep/index.js': 'module.exports = 4',
}

describe('the prefetch walk', () => {
  test('visits the closure by the first test file that reaches a module, then depth', async () => {
    const root = writeTree(TREE)
    const cacheDir = join(root, '.cache')
    const service = await createProjectTransformService(root, config(root, cacheDir), {
      hostedDir: cacheDir,
      priority: [join(root, 'a.test.js'), join(root, 'b.test.js')],
    })
    expect(service).not.toBeNull()
    drain(() => service?.step() ?? false)
    // a's closure first (shared, only-a, then leaf, one deeper), then b and what only b reaches.
    expect(counters().order).toEqual([
      'a.test.js',
      'shared.js',
      'only-a.js',
      'leaf.js',
      'b.test.js',
      'deep.js',
    ])
    expect(service?.stats.prefetched).toBe(6)
    expect(service?.stats.onDemand).toBe(0)
  })

  test('skips a module no rule takes and anything in node_modules', async () => {
    const root = writeTree(TREE)
    const cacheDir = join(root, '.cache')
    const service = await createProjectTransformService(root, config(root, cacheDir), {
      hostedDir: cacheDir,
      priority: [join(root, 'a.test.js')],
    })
    drain(() => service?.step() ?? false)
    expect(counters().order).not.toContain('index.js')
    expect(counters().order).not.toContain('data.json')
  })

  test('a request on demand is served at once, and its files are not made twice', async () => {
    const root = writeTree(TREE)
    const cacheDir = join(root, '.cache')
    const service = await createProjectTransformService(root, config(root, cacheDir), {
      hostedDir: cacheDir,
      priority: [join(root, 'a.test.js')],
    })
    const file = join(root, 'leaf.js')
    const reply = service?.serve({
      kind: 'transform',
      service: service.fingerprint,
      filename: file,
      source: 'module.exports = 2',
      instrument: false,
      key: `k:${file}`,
      mode: 'sync',
    })
    expect(reply).toEqual({ kind: 'done' })
    expect(counters().order).toEqual(['leaf.js'])
    drain(() => service?.step() ?? false)
    expect(counters().order.filter((name) => name === 'leaf.js')).toHaveLength(1)
    expect(service?.stats.onDemand).toBe(1)
  })

  test('a service with no prefetch walks nothing, and a demoted rule answers run-here', async () => {
    const root = writeTree(TREE)
    const cacheDir = join(root, '.cache')
    const service = await createProjectTransformService(root, config(root, cacheDir), {
      hostedDir: cacheDir,
      priority: [join(root, 'a.test.js')],
      prefetch: false,
    })
    if (service === null) throw new Error('no service')
    expect(service.step()).toBe(false)
    const file = join(root, 'shared.js')
    const asked = {
      kind: 'transform',
      service: service.fingerprint,
      filename: file,
      source: "require('./leaf')",
      instrument: false,
      key: `k:${file}`,
      mode: 'sync',
    } as const
    expect(service.serve(asked)).toEqual({ kind: 'done' })
    // What it made is not followed: `leaf.js` is never made.
    service.enqueue([join(root, 'b.test.js')])
    drain(() => service.step())
    expect(counters().order).toEqual(['shared.js'])
    service.demote([0])
    expect(service.serve({ ...asked, filename: join(root, 'leaf.js') })).toEqual({
      kind: 'run-here',
    })
    expect(service.takes(join(root, 'leaf.js'))).toBe(false)
  })

  test('a module a stand-in compiles, or no rule takes, is not taken', async () => {
    const root = writeTree(TREE)
    const cacheDir = join(root, '.cache')
    const service = await createProjectTransformService(root, config(root, cacheDir), {
      hostedDir: cacheDir,
      priority: [],
    })
    expect(service?.takes(join(root, 'leaf.js'))).toBe(true)
    expect(service?.takes(join(root, 'data.json'))).toBe(false)
    expect(service?.takes(join(root, 'node_modules/dep/index.js'))).toBe(false)
  })

  test('a project with no transform rules has no service', async () => {
    const root = writeTree(TREE)
    const none = { ...config(root, join(root, '.cache')), transform: undefined }
    const { transform: _transform, ...rest } = none
    expect(
      await createProjectTransformService(root, rest, { hostedDir: root, priority: [] }),
    ).toBeNull()
  })
})

function inProcess(
  service: { serve(request: TransformServiceRequest): unknown } | null,
  log: TransformServiceRequest[] = [],
): TransformServiceClient {
  return {
    request(request) {
      log.push(request)
      return (service?.serve(request) ?? { kind: 'done' }) as ReturnType<
        TransformServiceClient['request']
      >
    },
  }
}

describe('a worker-shaped loader', () => {
  const entry = "module.exports = require('./leaf') + 1"
  const files = { ...TREE, 'entry.test.js': entry }

  test('reads through the client and loads no transformer itself', async () => {
    const root = writeTree(files)
    const cacheDir = join(root, '.cache')
    const loaderConfig = config(root, cacheDir)
    const service = await createProjectTransformService(root, loaderConfig, {
      hostedDir: cacheDir,
      priority: [],
    })
    // The service loaded the transformer once, as it was made.
    expect(counters().loads).toBe(1)
    const log: TransformServiceRequest[] = []
    const loader = await createProjectLoader(root, loaderConfig, neutralPolicy.module, {
      transformClient: { client: inProcess(service, log) },
    })
    const registry = loader.createFileRegistry(join(root, 'entry.test.js'), { tier: 'registry' })
    expect(await registry.import(join(root, 'entry.test.js'))).toBeDefined()
    expect(counters().loads).toBe(1)
    expect(service?.stats.transforms).toBeGreaterThan(0)
    expect(log.some((request) => request.kind === 'transform')).toBe(true)
  })

  test('with a client that is gone it loads once itself, and what the load wrote to Error is put back', async () => {
    const root = writeTree({
      ...files,
      'counting.cjs': `${COUNTING}
const make = module.exports.createTransformer
module.exports.createTransformer = (...args) => {
  Error.prepareStackTrace = () => 'the transformer'
  Error.stackTraceLimit = 3
  return make(...args)
}`,
    })
    const cacheDir = join(root, '.cache')
    const before = {
      formatter: Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace'),
      limit: Error.stackTraceLimit,
    }
    const gone: string[] = []
    const loader = await createProjectLoader(root, config(root, cacheDir), neutralPolicy.module, {
      transformClient: {
        client: { request: () => ({ kind: 'unavailable', reason: 'test' }) },
        onUnavailable: (reason) => gone.push(reason),
      },
    })
    expect(gone).toEqual(['test'])
    expect(counters().loads).toBe(1)
    const registry = loader.createFileRegistry(join(root, 'entry.test.js'), { tier: 'registry' })
    await registry.import(join(root, 'entry.test.js'))
    expect(counters().loads).toBe(1)
    expect(counters().order).toContain('entry.test.js')
    expect(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')).toEqual(before.formatter)
    expect(Error.stackTraceLimit).toBe(before.limit)
  })
})

describe("the record probe is the worker's pipeline", () => {
  const instrumenter = {
    name: 'test-istanbul',
    instrument: (code: string) => ({ code: `/* instrumented */${code}`, map: null }),
  }
  const coverage = { shouldInstrument: () => true, instrumenter }

  /** A worker reads `readFirst` (the way `how` says) through a service, and leaves its records. */
  async function workerRead(root: string, how: 'import' | 'require', file: string): Promise<void> {
    const cacheDir = join(root, '.cache')
    const loaderConfig = config(root, cacheDir)
    const first = await createProjectTransformService(root, loaderConfig, {
      hostedDir: cacheDir,
      priority: [],
      coverage,
    })
    const loader = await createProjectLoader(root, loaderConfig, neutralPolicy.module, {
      transformClient: { client: inProcess(first) },
      coverage,
    })
    const registry = loader.createFileRegistry(join(root, 'entry.test.js'), { tier: 'registry' })
    if (how === 'import') await registry.import(file)
    else registry.require(join(root, 'entry.test.js'))
  }

  test('a record made through the async path counts too', async () => {
    const root = writeTree({ ...TREE, 'entry.test.js': "module.exports = require('./leaf')" })
    const cacheDir = join(root, '.cache')
    const loaderConfig = config(root, cacheDir)
    const first = await createProjectTransformService(root, loaderConfig, {
      hostedDir: cacheDir,
      priority: [],
      coverage,
    })
    const transform = loaderConfig.transform
    if (transform === undefined) throw new Error('no transform')
    const pipeline = createPipeline(
      pipelineOptions(root, loaderConfig, false, {
        transformers: await createRemoteJestHost(transform, {
          client: inProcess(first),
          hostedDir: cacheDir,
          cacheDir,
        }),
        instrumenter,
      }),
    )
    const leaf = join(root, 'leaf.js')
    await pipeline.transformAsync({
      filename: leaf,
      source: 'module.exports = 2',
      role: 'source',
      consumer: 'require',
      instrument: true,
    })
    rmSync(join(cacheDir, 'h'), { recursive: true, force: true })
    const made = counters().order.length
    const again = await createProjectTransformService(root, loaderConfig, {
      hostedDir: cacheDir,
      priority: [join(root, 'entry.test.js')],
      coverage,
    })
    drain(() => again?.step() ?? false)
    expect(counters().order.slice(made)).not.toContain('leaf.js')
  })

  for (const how of ['require', 'import'] as const) {
    test(`a file the worker has the instrumented record of (read by ${how}) is not made again`, async () => {
      const root = writeTree({ ...TREE, 'entry.test.js': "module.exports = require('./leaf')" })
      const cacheDir = join(root, '.cache')
      await workerRead(
        root,
        how,
        how === 'import' ? join(root, 'leaf.js') : join(root, 'entry.test.js'),
      )
      // The hosted entries are gone (pruned) while the pipeline records stay: only the probe can say
      // the worker has the file, and it is the only thing between the walk and a transformer call.
      rmSync(join(cacheDir, 'h'), { recursive: true, force: true })
      // The transformer module is loaded once per process, so what the second service makes is what follows.
      const made = counters().order.length
      const again = await createProjectTransformService(root, config(root, cacheDir), {
        hostedDir: cacheDir,
        priority: [join(root, 'entry.test.js')],
        coverage,
      })
      drain(() => again?.step() ?? false)
      // The walk's own roots are made plain, so entry.test.js is made; leaf.js has a record.
      expect(counters().order.slice(made)).not.toContain('leaf.js')
    })
  }
})
