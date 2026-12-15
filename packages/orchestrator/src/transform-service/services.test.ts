// The run's transform services (D305): a thread per setup that prefetches in the queue's order,
// answers a worker's request first, and, when it ends, says so once and answers every waiter
// `unavailable`.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { SerializedLoaderConfig } from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import { createBlockingPortClient, newSignal, signalGone, signalReply } from './channel.ts'
import { type ServiceSpec, startTransformServices } from './services.ts'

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

function specOf(root: string, transformer: string, priority: readonly string[]): ServiceSpec {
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
  return { key: 'k', label: 'test', root, config, priority }
}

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
      const reply = createBlockingPortClient(first.port, first.signal).request({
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
      const reply = createBlockingPortClient(first.port, first.signal, 50).request({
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
      const again = createBlockingPortClient(first.port, first.signal).request({
        kind: 'forget',
        service: first.service,
        paths: [],
      })
      expect(again.kind).toBe('unavailable')
    } finally {
      await services.close()
    }
  })

  it("the signal's states are the worker's: 0 idle, 1 replied, 2 gone", () => {
    // `worker/transform-client.ts` has the same three values, which the two nodes can't share.
    const signal = newSignal()
    signalReply(signal)
    expect(Atomics.load(signal, 0)).toBe(1)
    signalGone(signal)
    expect(Atomics.load(signal, 0)).toBe(2)
  })
})
