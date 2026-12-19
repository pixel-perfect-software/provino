// The run's transform services (D305): a thread per setup that prefetches in the queue's order,
// answers a worker's request first, and, when it ends, says so once and answers every waiter
// `unavailable`.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import { createPortClient } from '@provino/rpc'
import type { SerializedLoaderConfig } from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import { startTransformServices } from './services.ts'
import { type ServiceMember, type ServiceSpec, serviceSpecsFor } from './specs.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function writeTree(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-service-run-')))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

const PASS = `module.exports = { process: (source) => ({ code: source }) }`
const EXITS = `
const { isMainThread } = require('node:worker_threads')
module.exports = { process: (source) => { if (!isMainThread) process.exit(3); return { code: source } } }
`

function specOf(
  root: string,
  transformer: string,
  priority: readonly string[],
  key = 'k',
): ServiceSpec {
  const config: SerializedLoaderConfig = {
    hoist: null,
    moduleScope: [],
    extensions: ['.js', '.json'],
    conditions: ['node'],
    tsconfig: false,
    mappers: [],
    typescript: 'oxc',
    cacheDir: join(root, '.cache'),
    transform: {
      rules: [
        {
          pattern: '\\.js$',
          transformer: { module: join(root, transformer), export: 'default' },
          options: {},
        },
      ],
      ignorePatterns: ['/node_modules/'],
      config: {},
      hoistedMarkers: [],
    },
  }
  return { key, label: 'test', root, config, priority }
}

// Blocks its thread inside a transform for good (here: twenty seconds): no reply, no exit, no beat.
const STUCK = `
const { isMainThread } = require('node:worker_threads')
module.exports = { process: (source) => {
  if (!isMainThread) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000)
  return { code: source }
} }
`
// Writes a line to the thread's stderr and exits it, when asked to transform.
const LATE = `
const { isMainThread } = require('node:worker_threads')
module.exports = { process: (source) => {
  if (!isMainThread) { process.stderr.write('late output\\n'); process.exit(3) }
  return { code: source }
} }
`
// Reads its own package's version when it loads, and writes it beside itself when it transforms.
const VERSIONED = `
const fs = require('node:fs')
const path = require('node:path')
const version = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version
module.exports = { process: (source) => {
  fs.writeFileSync(path.join(__dirname, 'seen.txt'), version)
  return { code: source }
} }
`

// In a service thread: notes that it started a file, then blocks until the test writes `release`,
// then notes that it finished.
const BLOCKING = `
const fs = require('node:fs')
const path = require('node:path')
const { isMainThread } = require('node:worker_threads')
const marks = path.join(__dirname, 'marks')
module.exports = { process: (source, file) => {
  if (!isMainThread) {
    const name = path.basename(file)
    fs.writeFileSync(path.join(marks, 'started-' + name), '')
    const pause = new Int32Array(new SharedArrayBuffer(4))
    while (!fs.existsSync(path.join(__dirname, 'release'))) Atomics.wait(pause, 0, 0, 5)
    fs.writeFileSync(path.join(marks, 'finished-' + name), '')
  }
  return { code: source }
} }
`

const entry = import.meta.resolve('@provino/orchestrator/transform-service')

describe('the transform services', () => {
  it('prefetch walks the queue before a worker asks, and a request jumps ahead', async () => {
    const root = writeTree({
      'pass.cjs': PASS,
      'a.test.js': "require('./lib')\n",
      'lib.js': "require('./deep')\n",
      'deep.js': 'module.exports = 1\n',
      'late.js': 'module.exports = 2\n',
    })
    const warnings: string[] = []
    const services = await startTransformServices(
      [specOf(root, 'pass.cjs', [join(root, 'a.test.js')])],
      { entry, stderr: process.stderr, onWarning: (message) => warnings.push(message) },
    )
    try {
      let report = await services.report()
      for (let i = 0; i < 500 && (report[0]?.prefetched ?? 0) < 3; i++)
        report = await services.report()
      // The test file and the two files it reaches were made before anything asked.
      expect(report[0]?.prefetched).toBe(3)
      expect(report[0]?.onDemand).toBe(0)
      // A file nothing reaches (a computed `require`) is made when a worker asks.
      const channels = services.channels()
      const first = channels?.services[0]
      if (first === undefined) throw new Error('no channel')
      const source = 'module.exports = 2\n'
      const reply = createPortClient({ port: first.port, signal: first.signal }).request({
        kind: 'transform',
        service: first.service,
        filename: join(root, 'late.js'),
        source,
        instrument: false,
        key: null,
        mode: 'sync',
      })
      expect(reply).toEqual({ kind: 'done' })
      const after = await services.report()
      expect(after[0]?.onDemand).toBe(1)
      expect(warnings).toEqual([])
    } finally {
      await services.close()
    }
  })

  it('a service that ends warns once and answers a waiter unavailable', async () => {
    const root = writeTree({ 'exit.cjs': EXITS, 'a.test.js': 'module.exports = 1\n' })
    const warnings: string[] = []
    const services = await startTransformServices([specOf(root, 'exit.cjs', [])], {
      entry,
      stderr: process.stderr,
      onWarning: (message) => warnings.push(message),
    })
    try {
      const first = services.channels()?.services[0]
      if (first === undefined) throw new Error('no channel')
      const reply = createPortClient({
        port: first.port,
        signal: first.signal,
        sliceMs: 50,
      }).request({
        kind: 'transform',
        service: first.service,
        filename: join(root, 'a.test.js'),
        source: 'module.exports = 1\n',
        instrument: false,
        key: null,
        mode: 'sync',
      })
      expect(reply.kind).toBe('unavailable')
      // The thread's exit reaches this thread's event loop after the wait ends.
      for (let i = 0; i < 500 && warnings.length === 0; i++) await services.report()
      expect(warnings.length).toBe(1)
      expect(warnings[0]).toMatch(/the transform service for test stopped/)
      // Every later request is answered at once.
      const again = createPortClient({ port: first.port, signal: first.signal }).request({
        kind: 'forget',
        service: first.service,
        paths: [],
      })
      expect(again.kind).toBe('unavailable')
    } finally {
      await services.close()
    }
  })

  it('a thread that stops beating without saying so is a service that is gone', async () => {
    const root = writeTree({ 'stuck.cjs': STUCK, 'a.test.js': 'module.exports = 1\n' })
    const services = await startTransformServices([specOf(root, 'stuck.cjs', [])], {
      entry,
      stderr: process.stderr,
      onWarning: () => {},
    })
    try {
      const first = services.channels()?.services[0]
      if (first === undefined) throw new Error('no channel')
      // The thread blocks inside the transformer: no reply, no exit event, no beat.
      const reply = createPortClient({
        port: first.port,
        signal: first.signal,
        sliceMs: 20,
        deadlineMs: 400,
      }).request({
        kind: 'transform',
        service: first.service,
        filename: join(root, 'a.test.js'),
        source: 'module.exports = 1\n',
        instrument: false,
        key: null,
        mode: 'sync',
      })
      expect(reply).toMatchObject({
        kind: 'unavailable',
        reason: expect.stringMatching(/stopped answering/),
      })
    } finally {
      await services.close()
    }
  })

  it('a run that has ended hears nothing of a thread a later run took over', async () => {
    const root = writeTree({ 'late.cjs': LATE, 'a.test.js': 'module.exports = 1\n' })
    const heard = { first: [] as string[], second: [] as string[], warnings: [] as string[] }
    const sink = (into: string[]) =>
      new Writable({
        write(chunk, _encoding, done) {
          into.push(String(chunk))
          done()
        },
      })
    const first = await startTransformServices([specOf(root, 'late.cjs', [])], {
      entry,
      stderr: sink(heard.first),
      onWarning: (message) => heard.warnings.push(message),
    })
    await first.close()
    const second = await startTransformServices([specOf(root, 'late.cjs', [])], {
      entry,
      stderr: sink(heard.second),
      onWarning: (message) => heard.warnings.push(message),
    })
    expect(second.size).toBe(1)
    const channel = second.channels()?.services[0]
    if (channel === undefined) throw new Error('no channel')
    await second.close()
    // After both runs ended, the thread writes a line and exits.
    createPortClient({ port: channel.port, signal: channel.signal, sliceMs: 50 }).request({
      kind: 'transform',
      service: channel.service,
      filename: join(root, 'a.test.js'),
      source: 'module.exports = 1\n',
      instrument: false,
      key: null,
      mode: 'sync',
    })
    for (let i = 0; i < 5000 && second.size > 0; i++) await new Promise((r) => setImmediate(r))
    expect(second.size).toBe(0)
    // The thread's output and its stop are for no run now.
    expect(heard).toEqual({ first: [], second: [], warnings: [] })
  })

  it('a setup whose transformer package changed gets a new thread, not the kept one', async () => {
    const root = writeTree({
      'node_modules/versioned/package.json': '{"name":"versioned","version":"1.0.0"}',
      'node_modules/versioned/index.cjs': VERSIONED,
      'a.test.js': 'module.exports = 1\n',
      'b.test.js': 'module.exports = 2\n',
    })
    const seen = (): string => readFileSync(join(root, 'node_modules/versioned/seen.txt'), 'utf8')
    const options = { entry, stderr: process.stderr, onWarning: () => {} }
    const asking = (services: Awaited<ReturnType<typeof startTransformServices>>, file: string) => {
      const channel = services.channels()?.services[0]
      if (channel === undefined) throw new Error('no channel')
      return createPortClient({ port: channel.port, signal: channel.signal, sliceMs: 50 }).request({
        kind: 'transform',
        service: channel.service,
        filename: join(root, file),
        source: `module.exports = ${file.length}\n`,
        instrument: false,
        key: null,
        mode: 'sync',
      })
    }
    const spec = specOf(root, 'node_modules/versioned/index.cjs', [])
    const first = await startTransformServices([spec], options)
    expect(asking(first, 'a.test.js')).toEqual({ kind: 'done' })
    expect(seen()).toBe('1.0.0')
    await first.close()
    // The package is upgraded between two runs of one process.
    writeFileSync(
      join(root, 'node_modules/versioned/package.json'),
      '{"name":"versioned","version":"2.0.0"}',
    )
    const second = await startTransformServices([spec], options)
    expect(asking(second, 'b.test.js')).toEqual({ kind: 'done' })
    expect(seen()).toBe('2.0.0')
    await second.close()
  })

  it('requests queued behind a busy thread start a second one, and the two serve at once', async () => {
    const root = writeTree({ 'blocking.cjs': BLOCKING, 'marks/.keep': '' })
    // Six workers: a pool of two threads.
    const services = await startTransformServices([specOf(root, 'blocking.cjs', [])], {
      entry,
      stderr: process.stderr,
      onWarning: () => {},
      maxWorkers: 6,
    })
    try {
      const service = services.channels()?.services[0]?.service
      if (service === undefined) throw new Error('no service')
      const replies = ['a', 'b', 'c'].map((name) =>
        services.serve({
          kind: 'transform',
          service,
          filename: join(root, `${name}.test.js`),
          source: `module.exports = '${name}'\n`,
          instrument: false,
          key: null,
          mode: 'sync',
        }),
      )
      const marks = (): string[] => readdirSync(join(root, 'marks'))
      const started = (): number => marks().filter((name) => name.startsWith('started-')).length
      // The second thread starts and loads the transformer; nothing is released until both run.
      for (let i = 0; i < 3000 && started() < 2; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(started()).toBe(2)
      expect(marks().filter((name) => name.startsWith('finished-'))).toEqual([])
      writeFileSync(join(root, 'release'), '')
      expect(await Promise.all(replies)).toEqual([
        { kind: 'done' },
        { kind: 'done' },
        { kind: 'done' },
      ])
      expect(existsSync(join(root, 'marks', 'finished-c.test.js'))).toBe(true)
      const [report] = await services.report()
      expect(report?.threads).toBe(2)
      expect(report?.transforms).toBe(3)
    } finally {
      await services.close()
    }
  })

  it('ensure starts what a later run needs, and says how many it started', async () => {
    const root = writeTree({
      'pass.cjs': PASS,
      'other.cjs': `${PASS}\n// another setup`,
      'a.test.js': 'module.exports = 1\n',
    })
    const services = await startTransformServices([specOf(root, 'pass.cjs', [], 'one')], {
      entry,
      stderr: process.stderr,
      onWarning: () => {},
    })
    try {
      expect(services.size).toBe(1)
      const both = [specOf(root, 'pass.cjs', [], 'one'), specOf(root, 'other.cjs', [], 'two')]
      // A setup that had no file before gets its service; the one it has is only given its files.
      expect(await services.ensure(both)).toBe(1)
      expect(services.size).toBe(2)
      expect(await services.ensure(both)).toBe(0)
      expect(services.size).toBe(2)
    } finally {
      await services.close()
    }
  })
})

describe('serviceSpecsFor', () => {
  const loaderOf = (transformer: string): SerializedLoaderConfig =>
    specOf('/p', transformer, []).config
  const member = (
    name: string,
    loader: SerializedLoaderConfig,
    files: string[],
  ): ServiceMember => ({
    name,
    rootDir: '/p',
    config: { loader, setupFiles: [], setupFilesAfterEnv: [] },
    files,
  })

  it('projects of one transform setup share one service, which walks theirs in turn', () => {
    const specs = serviceSpecsFor([
      member('a', loaderOf('t.cjs'), ['/p/a1.test.js', '/p/a2.test.js']),
      member('b', loaderOf('t.cjs'), ['/p/b1.test.js']),
    ])
    expect(specs.length).toBe(1)
    expect(specs[0]?.priority).toEqual(['/p/a1.test.js', '/p/a2.test.js', '/p/b1.test.js'])
  })

  it('two setups get a service each, and a project with no file or no transform gets none', () => {
    const { transform: _transform, ...bare } = loaderOf('t.cjs')
    const none: SerializedLoaderConfig = bare
    const specs = serviceSpecsFor([
      member('a', loaderOf('one.cjs'), ['/p/a.test.js']),
      member('b', loaderOf('two.cjs'), ['/p/b.test.js']),
      member('c', loaderOf('three.cjs'), []),
      member('d', none, ['/p/d.test.js']),
    ])
    expect(specs.map((spec) => spec.label)).toEqual(['a', 'b'])
    expect(new Set(specs.map((spec) => spec.key)).size).toBe(2)
  })
})
