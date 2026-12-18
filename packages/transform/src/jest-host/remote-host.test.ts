import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  SerializedTransformConfig,
  TransformServiceClient,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'
import { afterAll, describe, expect, test } from 'provino'
import { createJestHost, type HostStats } from './index.ts'
import { createRemoteJestHost } from './remote-host.ts'
import { createHostService } from './service.ts'
import {
  clientFor,
  configFor,
  fixture,
  requestFor,
  tempDirs,
  testFile,
  tools,
  writeTransformer,
} from './test-remote.ts'

const temp = tempDirs(afterAll)

const source = readFileSync(testFile, 'utf8')

async function remoteFor(config: SerializedTransformConfig, log: TransformServiceRequest[] = []) {
  const hostedDir = temp()
  const service = await createHostService(config, { hostedDir })
  const stats: HostStats = { loads: 0 }
  const host = await createRemoteJestHost(config, {
    client: clientFor(service, log),
    hostedDir,
    stats,
  })
  return { host, stats, service, hostedDir, log }
}

describe('a recognised transformer, through the service', () => {
  for (const [name, tool] of Object.entries(tools)) {
    test(`${name}: the hosted source equals the real host's, and the worker loads nothing`, async () => {
      const config = configFor(tool.module, tool.options)
      const real = await createJestHost(config)
      const { host, stats, log } = await remoteFor(config)
      expect(host.fingerprint).toBe(real.fingerprint)
      expect(host.handles(testFile)).toBe(true)
      expect(host.handles(join(fixture, 'node_modules/x/index.ts'))).toBe(false)
      const request = requestFor(testFile, source)
      const key = host.cacheKey(request)
      expect(key).toBe(real.cacheKey(request))
      expect(host.transform(request, key)).toEqual(real.transform(request, key))
      expect(stats.loads).toBe(0)
      // The key was made in the worker: only the transform went to the service.
      expect(log.map((entry) => entry.kind)).toEqual(['transform'])
    })
  }

  test('a second transform of the same file is read from the hosted store: no round trip', async () => {
    const tool = tools['babel-jest']
    const { host, log } = await remoteFor(configFor(tool.module, tool.options))
    const request = requestFor(testFile, source)
    const key = host.cacheKey(request)
    host.transform(request, key)
    host.transform(request, key)
    expect(log.filter((entry) => entry.kind === 'transform')).toHaveLength(1)
  })

  test('the async form goes to the service in async mode', async () => {
    const tool = tools['babel-jest']
    const { host, log } = await remoteFor(configFor(tool.module, tool.options))
    const request = requestFor(testFile, source)
    const key = await host.cacheKeyAsync(request)
    const hosted = await host.transformAsync(request, key)
    expect(hosted.code).toContain('_getJestObj')
    expect(log.at(-1)).toMatchObject({ kind: 'transform', mode: 'async' })
  })
})

describe('an unknown transformer, through the service', () => {
  const file = join(fixture, 'src/plain.js')
  function config(body: string, extra = '') {
    const path = writeTransformer(
      temp(),
      'transformer.cjs',
      `${extra}\nmodule.exports = { getCacheKey: (s) => 'k:' + s.length, process(source) { ${body} } }`,
    )
    return configFor(path, {}, '\\.js$')
  }

  test("its key is the service's, one request each, and the worker loads nothing", async () => {
    const { host, stats, log } = await remoteFor(
      config('return { code: "module.exports = " + source.length }'),
    )
    const request = requestFor(file, 'abc')
    expect(host.cacheKey(request)).toBe('k:3')
    expect(host.transform(request, 'k:3').code).toBe('module.exports = 3')
    expect(log.map((entry) => entry.kind)).toEqual(['ready', 'key', 'transform'])
    expect(stats.loads).toBe(0)
  })

  test('a load error rejects the host with the same code and text', async () => {
    const missing = `${temp()}/missing.cjs`
    const bad = configFor(missing, {}, '\\.js$')
    const real = await createJestHost(bad).catch((error: Error) => error)
    const remote = await remoteFor(bad).catch((error: Error) => error)
    expect(remote).toBeInstanceOf(Error)
    expect(real).toBeInstanceOf(Error)
    expect((remote as Error & { code: string }).code).toBe((real as Error & { code: string }).code)
    expect((remote as Error).message.replace(/\n[\s\S]*/, '')).toContain(
      'could not load the transformer',
    )
  })

  test('envDelta of the load is replayed in the worker', async () => {
    delete process.env.PROVINO_REMOTE_LOAD
    try {
      const { host } = await remoteFor(
        config('return { code: "" }', "process.env.PROVINO_REMOTE_LOAD = 'x'"),
      )
      expect(host.handles(file)).toBe(true)
      expect(process.env.PROVINO_REMOTE_LOAD).toBe('x')
    } finally {
      delete process.env.PROVINO_REMOTE_LOAD
    }
  })

  test('a throw is rethrown with its class and message, or as the string', async () => {
    const error = await remoteFor(config("const e = new TypeError('boom'); throw e"))
    expect(() => error.host.transform(requestFor(file, 'a'), null)).toThrow(TypeError)
    try {
      error.host.transform(requestFor(file, 'a'), null)
    } catch (caught) {
      expect((caught as Error).name).toBe('TypeError')
      expect((caught as Error).message).toBe('boom')
    }
    const text = await remoteFor(config("throw 'just text'"))
    let thrown: unknown
    try {
      text.host.transform(requestFor(file, 'a'), null)
    } catch (caught) {
      thrown = caught
    }
    expect(thrown).toBe('just text')
  })

  test('a demoted rule runs in the worker: the host loads the transformer there', async () => {
    const { host, stats } = await remoteFor(
      config('Error.prepareStackTrace = (e) => String(e); return { code: "module.exports = 7" }'),
    )
    const before = Error.prepareStackTrace
    try {
      const request = requestFor(file, 'a')
      const key = host.cacheKey(request)
      expect(host.transform(request, key).code).toBe('module.exports = 7')
      expect(stats.loads).toBe(1)
    } finally {
      Error.prepareStackTrace = before
    }
  })
})

describe('when the service is gone', () => {
  test('the host loads the transformer itself, once, and goes on', async () => {
    const tool = tools['babel-jest']
    const hostedDir = temp()
    const stats: HostStats = { loads: 0 }
    const unavailable = {
      request: () => ({ kind: 'unavailable' as const, reason: 'exited' }),
    }
    const reasons: string[] = []
    const host = await createRemoteJestHost(configFor(tool.module, tool.options), {
      client: unavailable,
      hostedDir,
      stats,
      onUnavailable: (reason) => reasons.push(reason),
    })
    const request = requestFor(testFile, source)
    const key = host.cacheKey(request)
    const real = await createJestHost(configFor(tool.module, tool.options))
    expect(host.transform(request, key)).toEqual(real.transform(request, key))
    expect(host.transform(requestFor(testFile, `${source}\n`), key).code).toContain('_getJestObj')
    expect(stats.loads).toBe(1)
    expect(reasons).toEqual(['exited'])
  })

  test('a stand-in answer stays local', async () => {
    const tool = tools['ts-jest']
    const config = configFor(tool.module, tool.options)
    const { host } = await remoteFor(config)
    const real = await createJestHost(config)
    expect(host.standInFor?.(testFile)?.digest).toBe(real.standInFor?.(testFile)?.digest)
  })
})

describe('a service that cannot serve one file', () => {
  const file = join(fixture, 'src/plain.js')
  const other = join(fixture, 'src/other.js')
  function plainConfig(body: string): SerializedTransformConfig {
    const path = writeTransformer(
      temp(),
      'transformer.cjs',
      `module.exports = { getCacheKey: (s) => 'k:' + s.length, process(source) { ${body} } }`,
    )
    return configFor(path, {}, '\\.js$')
  }
  const answer = 'return { code: "module.exports = " + source.length }'

  test('a request made under another environment is left to the worker, and the service stays', async () => {
    const { service } = await remoteFor(plainConfig(answer))
    const base = {
      kind: 'transform' as const,
      service: service.fingerprint,
      filename: file,
      source: 'abc',
      instrument: false,
      key: 'k:3',
      mode: 'sync' as const,
    }
    expect(service.serve({ ...base, env: 'the-digest-of-another-environment' })).toMatchObject({
      kind: 'local',
    })
    expect(service.serve({ ...base, kind: 'transform' })).toMatchObject({ kind: 'done' })
    const asked = service.serve({
      kind: 'key',
      service: service.fingerprint,
      filename: file,
      source: 'abc',
      instrument: false,
      mode: 'sync',
      env: 'the-digest-of-another-environment',
    })
    expect(asked).toMatchObject({ kind: 'local' })
  })

  test("the worker's requests carry the digest of the environment its keys read", async () => {
    const { host, log } = await remoteFor(plainConfig(answer))
    const request = requestFor(file, 'abc')
    host.transform(request, host.cacheKey(request))
    const sent = log.filter((entry) => entry.kind === 'key' || entry.kind === 'transform')
    expect(sent.length).toBeGreaterThan(0)
    for (const entry of sent) expect(typeof (entry as { env?: unknown }).env).toBe('string')
  })

  test('a reply of local makes that one file here, and the next goes to the service', async () => {
    const config = plainConfig(answer)
    const hostedDir = temp()
    const service = await createHostService(config, { hostedDir })
    const log: TransformServiceRequest[] = []
    const real = clientFor(service, log)
    let refused = false
    const reasons: string[] = []
    const stats: HostStats = { loads: 0 }
    const host = await createRemoteJestHost(config, {
      client: {
        request(request) {
          if (request.kind === 'transform' && !refused) {
            refused = true
            log.push(request)
            return { kind: 'local' }
          }
          return real.request(request)
        },
      },
      hostedDir,
      stats,
      onUnavailable: (reason) => reasons.push(reason),
    })
    const first = requestFor(file, 'abc')
    expect(host.transform(first, 'k:3').code).toBe('module.exports = 3')
    expect(stats.loads).toBe(1)
    const second = requestFor(other, 'abcd')
    expect(host.transform(second, 'k:4').code).toBe('module.exports = 4')
    // The service made the second file, and the worker did not load again for it.
    expect(service.stats.transforms).toBe(1)
    expect(stats.loads).toBe(1)
    expect(reasons).toEqual([])
  })

  test("a hosted entry that cannot be written is the worker's own file, and the service is not given up", async () => {
    const config = plainConfig(answer)
    const hostedDir = temp()
    const service = await createHostService(config, { hostedDir })
    const reasons: string[] = []
    const stats: HostStats = { loads: 0 }
    const host = await createRemoteJestHost(config, {
      client: clientFor(service),
      hostedDir,
      stats,
      onUnavailable: (reason) => reasons.push(reason),
    })
    // A file where the store's shard root should be: nothing can be written under it.
    writeFileSync(join(hostedDir, 'h'), '')
    expect(host.transform(requestFor(file, 'abc'), 'k:3').code).toBe('module.exports = 3')
    expect(stats.loads).toBe(1)
    expect(reasons).toEqual([])
    rmSync(join(hostedDir, 'h'))
    expect(host.transform(requestFor(other, 'abcd'), 'k:4').code).toBe('module.exports = 4')
    expect(service.stats.transforms).toBe(2)
    expect(stats.loads).toBe(1)
    expect(reasons).toEqual([])
  })

  test('an asynchronous factory is loaded by the worker up front, so a later fallback needs no synchronous load', async () => {
    const path = writeTransformer(
      temp(),
      'async-factory.cjs',
      `module.exports = { createTransformer: async () => ({ getCacheKey: (s) => 'k:' + s.length, process: () => ({ code: 'module.exports = 5' }) }) }`,
    )
    const config = configFor(path, {}, '\\.js$')
    const hostedDir = temp()
    const service = await createHostService(config, { hostedDir })
    const real = clientFor(service)
    const stats: HostStats = { loads: 0 }
    const host = await createRemoteJestHost(config, {
      // The service answers `ready`, then is gone.
      client: {
        request: (request) =>
          request.kind === 'ready'
            ? real.request(request)
            : { kind: 'unavailable', reason: 'exited' },
      },
      hostedDir,
      stats,
    })
    expect(stats.loads).toBe(1)
    const request = requestFor(file, 'abc')
    expect(host.transform(request, host.cacheKey(request)).code).toBe('module.exports = 5')
  })
})

describe('a worker queued on the service', () => {
  const jsFile = join(fixture, 'src/plain.js')
  const cjsFile = join(fixture, 'src/plain.cjs')
  const body =
    'module.exports = { getCacheKey: (s) => "k:" + s.length, process(source) { return { code: "module.exports = " + source.length } } }'

  /**
   * A `.js` rule (and a `.cjs` one with `second`) over transformers the service loads, with a clock
   * the client moves. A synchronous request takes `next.wall` ms and reports `next.work` ms of work;
   * an asynchronous one is held until `release`.
   */
  async function queued(options: { budget?: number; second?: boolean } = {}) {
    const dir = temp()
    const first = writeTransformer(dir, 'one.cjs', body)
    const config = configFor(first, {}, '\\.js$')
    const both: SerializedTransformConfig = options.second
      ? {
          ...config,
          rules: [
            ...config.rules,
            {
              ...config.rules[0]!,
              pattern: '\\.cjs$',
              transformer: { module: writeTransformer(dir, 'two.cjs', body), export: 'default' },
            },
          ],
        }
      : config
    const hostedDir = temp()
    const service = await createHostService(both, { hostedDir })
    const clock = { now: 0 }
    const next = { wall: 0.5, work: 0 }
    const held: (() => void)[] = []
    const log: TransformServiceRequest[] = []
    const stamped = (reply: TransformServiceReply): TransformServiceReply =>
      reply.kind === 'ready' || reply.kind === 'unavailable'
        ? reply
        : { ...reply, workMs: next.work }
    const client: TransformServiceClient = {
      request(request) {
        log.push(request)
        const reply = service.serve(request) ?? { kind: 'done' as const }
        if (request.kind !== 'key' && request.kind !== 'transform') return reply
        if (request.mode === 'async') {
          const done = Promise.resolve(reply).then(stamped)
          return new Promise((resolve) => held.push(() => void done.then(resolve)))
        }
        if (reply instanceof Promise) return reply
        clock.now += next.wall
        return stamped(reply)
      },
    }
    const stats: HostStats = { loads: 0 }
    const host = await createRemoteJestHost(both, {
      client,
      hostedDir,
      stats,
      now: () => clock.now,
      ...(options.budget === undefined ? {} : { queueBudgetMs: options.budget }),
    })
    const keys = () => log.filter((entry) => entry.kind === 'key').length
    let count = 0
    /** A synchronous key request that takes `wall` ms with `work` of them the service's. */
    function ask(wall: number, work = 0, file = jsFile): string | null {
      next.wall = wall
      next.work = work
      count++
      return host.cacheKey(requestFor(file, 'a'.repeat(count)))
    }
    function release(at: number): void {
      clock.now = at
      for (const resolve of held.splice(0)) resolve()
    }
    return { host, stats, keys, ask, release, clock, nextSource: () => 'a'.repeat(++count) }
  }

  const rows: [name: string, budget: number | undefined, wall: number, work: number][] = [
    ['waits under the budget stay remote', 100, 20.5, 0],
    ['long service work with no wait stays remote', 100, 500.5, 500],
    ['with no budget a worker never goes local', undefined, 5000.5, 0],
  ]
  for (const [name, budget, wall, work] of rows) {
    test(name, async () => {
      const { ask, stats, keys } = await queued(budget === undefined ? {} : { budget })
      ask(0.5)
      for (let i = 0; i < 4; i++) ask(wall, work)
      expect(keys()).toBe(5)
      expect(stats.loads).toBe(0)
    })
  }

  test('a rule whose waits over the transport floor pass the budget goes local after three', async () => {
    const { ask, stats, keys } = await queued({ budget: 100 })
    ask(0.5)
    ask(40.5)
    ask(40.5)
    expect(stats.loads).toBe(0)
    expect(ask(40.5)).toBe('k:4')
    expect(keys()).toBe(4)
    expect(ask(0.5)).toBe('k:5')
    expect(keys()).toBe(4)
    expect(stats.loads).toBe(1)
  })

  test('a fixed transport cost is not queueing', async () => {
    const { ask, stats, keys } = await queued({ budget: 100 })
    for (let i = 0; i < 1000; i++) ask(0.5)
    expect(keys()).toBe(1000)
    expect(stats.loads).toBe(0)
  })

  test('requests in flight together count their shared wait once', async () => {
    const { host, ask, stats, keys, release, nextSource } = await queued({ budget: 100 })
    ask(0.5)
    const pending: Promise<string | null>[] = []
    for (let i = 0; i < 20; i++) pending.push(host.cacheKeyAsync(requestFor(jsFile, nextSource())))
    release(6)
    await Promise.all(pending)
    ask(0.5)
    expect(keys()).toBe(22)
    expect(stats.loads).toBe(0)
  })

  test('the demotion is per rule', async () => {
    const { ask, stats, keys } = await queued({ budget: 100, second: true })
    ask(0.5)
    ask(150.5)
    expect(keys()).toBe(2)
    ask(0.5)
    expect(keys()).toBe(2)
    expect(ask(0.5, 0, cjsFile)).toBe('k:4')
    expect(keys()).toBe(3)
    expect(stats.loads).toBe(1)
  })
})
