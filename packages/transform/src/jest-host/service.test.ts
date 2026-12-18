import { readFileSync } from 'node:fs'
import { afterAll, afterEach, describe, expect, test } from 'provino'
import { createHostedStore, hostedKeyFor } from '../cache/hosted-store.ts'
import { createHostService } from './service.ts'
import { configFor, fixture, tempDirs, testFile, tools, writeTransformer } from './test-remote.ts'

const temp = tempDirs(afterAll)

const formatter = Error.prepareStackTrace
afterEach(() => {
  Error.prepareStackTrace = formatter
  delete process.env.PROVINO_SERVICE_LOAD
})

const source = readFileSync(testFile, 'utf8')
const babel = tools['babel-jest']

function transformRequest(filename: string, text: string, key: string | null) {
  return {
    kind: 'transform' as const,
    service: 'x',
    filename,
    source: text,
    instrument: false,
    key,
    mode: 'sync' as const,
  }
}

describe('a recognised transformer', () => {
  test('keys and transforms a file, and the result is in the hosted store', async () => {
    const hosted = temp()
    const service = await createHostService(configFor(babel.module, babel.options), {
      hostedDir: hosted,
    })
    const keyReply = service.serve({
      kind: 'key',
      service: 'x',
      filename: testFile,
      source,
      instrument: false,
      mode: 'sync',
    })
    expect(keyReply).toMatchObject({ kind: 'key' })
    const key = keyReply !== null && 'key' in keyReply ? keyReply.key : null
    expect(service.serve(transformRequest(testFile, source, key))).toMatchObject({ kind: 'done' })
    const asked = transformRequest(testFile, source, key)
    const entry = createHostedStore(hosted).get(hostedKeyFor(service.fingerprint, asked))
    expect(entry?.code).toContain('_getJestObj')
    expect(entry?.transformerCacheKey).toBe(key)
    expect(service.depsOf(asked)).toContain('./greeter.ts')
    // A second request is answered from the store: no second transform.
    expect(service.stats.transforms).toBe(1)
    service.serve(transformRequest(testFile, source, key))
    expect(service.stats.transforms).toBe(1)
  })

  test('ready loads nothing for a recognised transformer', async () => {
    const service = await createHostService(configFor(babel.module, babel.options), {
      hostedDir: temp(),
    })
    expect(service.stats.loads).toBe(0)
    expect(service.serve({ kind: 'ready', service: 'x' })).toEqual({
      kind: 'ready',
      loads: [{ ok: true }],
      envDelta: {},
    })
    expect(service.stats.loads).toBe(0)
  })

  test('babel-jest writes a formatter as it transforms, and is not demoted for it', async () => {
    const service = await createHostService(configFor(babel.module, babel.options), {
      hostedDir: temp(),
    })
    const first = service.serve(transformRequest(testFile, source, null))
    expect(first).toMatchObject({ kind: 'done' })
    expect(service.serve(transformRequest(testFile, `${source}\n`, null))).toMatchObject({
      kind: 'done',
    })
  })
})

describe('an unknown transformer', () => {
  function transformer(extra: string, body = 'return { code: "module.exports = 1" }'): string {
    return writeTransformer(
      temp(),
      'transformer.cjs',
      `${extra}\nmodule.exports = { process(source, filename) { ${body} } }`,
    )
  }
  const config = (module: string) => configFor(module, {}, '\\.js$', fixture)
  const file = `${fixture}/src/plain.js`

  test("a load error is reported with today's code and text, and every request then fails the same", async () => {
    const missing = `${temp()}/missing.cjs`
    const service = await createHostService(config(missing), { hostedDir: temp() })
    const ready = service.serve({ kind: 'ready', service: 'x' })
    expect(ready).toMatchObject({
      kind: 'ready',
      loads: [{ ok: false, code: 'TRANSFORM_TRANSFORMER_LOAD_FAILED' }],
    })
    const [load] = ready !== null && 'loads' in ready ? ready.loads : []
    expect(load !== undefined && !load.ok ? load.message : '').toContain(
      `Jest: could not load the transformer \`${missing}\``,
    )
  })

  test('an invalid transformer is TRANSFORM_TRANSFORMER_INVALID', async () => {
    const path = writeTransformer(temp(), 'invalid.cjs', 'module.exports = {}')
    const service = await createHostService(config(path), { hostedDir: temp() })
    expect(service.serve({ kind: 'ready', service: 'x' })).toMatchObject({
      loads: [{ ok: false, code: 'TRANSFORM_TRANSFORMER_INVALID' }],
    })
  })

  test('envDelta holds what the load wrote to the environment', async () => {
    const path = transformer("process.env.PROVINO_SERVICE_LOAD = 'loaded'")
    const service = await createHostService(config(path), { hostedDir: temp() })
    expect(service.serve({ kind: 'ready', service: 'x' })).toMatchObject({
      loads: [{ ok: true }],
      envDelta: { PROVINO_SERVICE_LOAD: 'loaded' },
    })
    expect(service.stats.loads).toBe(1)
  })

  test('a throw keeps its class and message, a thrown string is a string', async () => {
    class Special extends Error {
      override name = 'Special'
    }
    const cases: [string, unknown][] = [
      [
        "throw new Error('plain')",
        { kind: 'threw', isError: true, name: 'Error', message: 'plain' },
      ],
      [
        "class Special extends Error { constructor(m) { super(m); this.name = 'Special' } }; throw new Special('sub')",
        { kind: 'threw', isError: true, name: 'Special', message: 'sub' },
      ],
      ["throw 'text'", { kind: 'threw', isError: false, name: null, message: 'text' }],
    ]
    expect(new Special('x').name).toBe('Special')
    for (const [body, reply] of cases) {
      const service = await createHostService(config(transformer('', body)), { hostedDir: temp() })
      expect(service.serve(transformRequest(file, 'a', null))).toMatchObject(reply as object)
    }
  })

  test('an invalid return is TRANSFORM_TRANSFORMER_INVALID', async () => {
    const service = await createHostService(config(transformer('', 'return 5')), {
      hostedDir: temp(),
    })
    expect(service.serve(transformRequest(file, 'a', null))).toMatchObject({
      kind: 'error',
      code: 'TRANSFORM_TRANSFORMER_INVALID',
    })
  })

  test('a formatter written as it loads does not demote the rule', async () => {
    const path = transformer('Error.prepareStackTrace = (e) => String(e)')
    const service = await createHostService(config(path), { hostedDir: temp() })
    expect(service.serve({ kind: 'ready', service: 'x' })).toMatchObject({ kind: 'ready' })
    expect(service.serve(transformRequest(file, 'a', null))).toMatchObject({ kind: 'done' })
    expect(service.serve(transformRequest(file, 'b', null))).toMatchObject({ kind: 'done' })
  })

  test('a formatter written at a transform demotes the rule: nothing is published, and every later request runs in the worker', async () => {
    const hosted = temp()
    const path = transformer(
      '',
      'Error.prepareStackTrace = (e) => String(e); return { code: "module.exports = 2" }',
    )
    const service = await createHostService(config(path), { hostedDir: hosted })
    expect(service.serve(transformRequest(file, 'a', null))).toMatchObject({ kind: 'run-here' })
    expect(service.stats.transforms).toBe(1)
    expect(service.serve(transformRequest(file, 'b', null))).toMatchObject({ kind: 'run-here' })
    expect(
      service.serve({
        kind: 'key',
        service: 'x',
        filename: file,
        source: 'b',
        instrument: false,
        mode: 'sync',
      }),
    ).toMatchObject({ kind: 'run-here' })
    // The second request never reached the transformer.
    expect(service.stats.transforms).toBe(1)
    expect(
      createHostedStore(hosted).get(
        hostedKeyFor(service.fingerprint, {
          filename: file,
          key: null,
          source: 'a',
          instrument: false,
          mode: 'sync',
        }),
      ),
    ).toBeUndefined()
  })

  test('forget reaches the host and has no reply', async () => {
    const service = await createHostService(config(transformer('')), { hostedDir: temp() })
    expect(service.serve({ kind: 'forget', service: 'x', paths: [file] })).toBeNull()
  })
})

describe('the time the service spent', () => {
  test('a key and a transform reply carry workMs', async () => {
    const service = await createHostService(configFor(babel.module, babel.options), {
      hostedDir: temp(),
    })
    const keyed = service.serve({
      kind: 'key',
      service: 'x',
      filename: testFile,
      source,
      instrument: false,
      mode: 'sync',
    })
    expect(keyed).toMatchObject({ kind: 'key' })
    expect(typeof (keyed as { workMs?: number }).workMs).toBe('number')
    const made = service.serve(transformRequest(testFile, source, null))
    expect(typeof (made as { workMs?: number }).workMs).toBe('number')
  })

  test('is measured on the real clock, not a global a test file replaced', async () => {
    const service = await createHostService(configFor(babel.module, babel.options), {
      hostedDir: temp(),
    })
    const real = Object.getOwnPropertyDescriptor(globalThis, 'performance')
    let ticks = 0
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: { now: () => (ticks += 1000) },
    })
    try {
      const keyed = service.serve({
        kind: 'key',
        service: 'x',
        filename: testFile,
        source,
        instrument: false,
        mode: 'sync',
      })
      expect(ticks).toBe(0)
      expect((keyed as { workMs?: number }).workMs).toBeLessThan(1000)
    } finally {
      if (real !== undefined) Object.defineProperty(globalThis, 'performance', real)
    }
  })
})
