// B29b (D223): under isolation `none` a file that leaves state in the worker's shared global or
// shared modules, which the next file starts with, gets one warning; under `registry` nothing is
// shared, so nothing is checked. Inline workers over the real entry (`runJobs`).
import type { WorkerEvent } from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import {
  eventsOf,
  runJobs,
  runtimeConfig,
  runtimeJob,
  runtimePolicy,
  trackedProjects,
} from './support.ts'

const project = trackedProjects(afterAll)

const warnings = (events: readonly WorkerEvent[]) =>
  eventsOf(events, 'console').filter((event) => event.level === 'warn')

const files = {
  // A CommonJS store and an ES module counter, shared by every file of a `none` worker.
  'store.js': 'exports.items = []\nexports.label = "fresh"',
  'counter.mjs': 'export let count = 0\nexport function bump() { count++ }',
  'a.test.js': [
    'globalThis.__sharedLeak = 1',
    "const store = require('./store.js')",
    "store.items.push('a')",
    "store.label = 'set by a'",
    "test('a', async () => { (await import('./counter.mjs')).bump() })",
  ].join('\n'),
  'b.test.js': [
    "test('b', async () => {",
    "  __trace.push('b sees leak=' + globalThis.__sharedLeak + ' items=' + require('./store.js').items.length",
    "    + ' count=' + (await import('./counter.mjs')).count)",
    '})',
  ].join('\n'),
  // The same writes, each put back by the file before it ends.
  'clean.test.js': [
    "const store = require('./store.js')",
    'let counter',
    'beforeAll(async () => {',
    '  globalThis.__sharedLeak = 1',
    "  store.items.push('clean')",
    "  counter = await import('./counter.mjs')",
    '})',
    "test('clean', () => { expect(store.items.length).toBe(1) })",
    'afterAll(() => {',
    '  delete globalThis.__sharedLeak',
    '  store.items.length = 0',
    '})',
  ].join('\n'),
}

describe('shared state a file leaves under isolation none (B29b)', () => {
  it('warns once, as the next file begins, naming the file that wrote and each value it left', async () => {
    const p = await project(files)
    const config = runtimeConfig(p.dir)
    const trace: string[] = []
    const run = await runJobs({
      config,
      isolation: 'none',
      trace,
      jobs: [runtimeJob(config, p.path('a.test.js')), runtimeJob(config, p.path('b.test.js'))],
    })
    // The leak is real: b starts with what a left.
    expect(trace).toContain('b sees leak=1 items=1 count=1')
    const [warning, ...more] = warnings(run.events)
    expect(more).toEqual([])
    expect(warning?.taskId).toBe(null)
    expect(warning?.stream).toBe('stderr')
    expect(warning?.text).toBe(
      `Provino: ${p.path('a.test.js')} changed shared state that ${p.path('b.test.js')} starts with, under isolation 'none': globalThis.__sharedLeak, store.js: items.0, store.js: items.length, store.js: label, counter.mjs: count. A test may pass or fail by file order: put them back in the file that changed them (an afterAll), or use isolation 'registry'.\n`,
    )
    // Sent while b runs, before its tests: after a's file-end and b's file-collect-start.
    const kinds = run.events.map((event) => event.type)
    const at = run.events.indexOf(warning as WorkerEvent)
    expect(kinds.indexOf('file-collect-start', kinds.indexOf('file-end'))).toBeLessThan(at)
    expect(at).toBeLessThan(kinds.indexOf('test-start', kinds.indexOf('file-end')))
    // A warning, never a failure.
    expect(eventsOf(run.events, 'test-end').map((event) => event.result.state)).toEqual([
      'pass',
      'pass',
    ])
  })

  it('names each value once per worker', async () => {
    const p = await project({ ...files, 'c.test.js': files['b.test.js'].replace("'b'", "'c'") })
    const config = runtimeConfig(p.dir)
    const run = await runJobs({
      config,
      isolation: 'none',
      jobs: ['a', 'b', 'a', 'c'].map((name) => runtimeJob(config, p.path(`${name}.test.js`))),
    })
    // The second a writes the same global and pushes another item: only the new index is news.
    expect(warnings(run.events).map((event) => event.text.split("'none': ")[1])).toEqual([
      "globalThis.__sharedLeak, store.js: items.0, store.js: items.length, store.js: label, counter.mjs: count. A test may pass or fail by file order: put them back in the file that changed them (an afterAll), or use isolation 'registry'.\n",
      "store.js: items.1. A test may pass or fail by file order: put it back in the file that changed it (an afterAll), or use isolation 'registry'.\n",
    ])
  })

  it('says nothing under registry, where no file starts with another file’s state', async () => {
    const p = await project(files)
    const config = runtimeConfig(p.dir)
    const trace: string[] = []
    const run = await runJobs({
      config,
      trace,
      jobs: [runtimeJob(config, p.path('a.test.js')), runtimeJob(config, p.path('b.test.js'))],
    })
    expect(trace).toContain('b sees leak=undefined items=0 count=0')
    expect(warnings(run.events)).toEqual([])
  })

  it('says nothing for a file that puts back what it changed', async () => {
    const p = await project(files)
    const config = runtimeConfig(p.dir)
    const run = await runJobs({
      config,
      isolation: 'none',
      trace: [],
      jobs: [runtimeJob(config, p.path('clean.test.js')), runtimeJob(config, p.path('b.test.js'))],
    })
    expect(eventsOf(run.events, 'test-end').map((event) => event.result.state)).toEqual([
      'pass',
      'pass',
    ])
    expect(warnings(run.events)).toEqual([])
  })

  it('says nothing for what every file’s setup file writes, or for the worker’s last file', async () => {
    const p = await project({
      ...files,
      'setup.js': 'globalThis.__perFileValue = { fresh: true }',
    })
    const config = runtimeConfig(p.dir, { setupFiles: [p.path('setup.js')] })
    const setupOnly = await runJobs({
      config,
      isolation: 'none',
      trace: [],
      jobs: [runtimeJob(config, p.path('b.test.js')), runtimeJob(config, p.path('b.test.js'))],
    })
    expect(warnings(setupOnly.events)).toEqual([])
    const lastFile = await runJobs({
      config,
      isolation: 'none',
      jobs: [runtimeJob(config, p.path('a.test.js'))],
    })
    expect(warnings(lastFile.events)).toEqual([])
  })
})

describe('the shared-state check never fails a file, and does not cry wolf (B29b review)', () => {
  // A CommonJS module whose exports can't be listed: a revoked proxy throws on every trap.
  const revoked =
    'const { proxy, revoke } = Proxy.revocable({}, {})\nrevoke()\nmodule.exports = proxy'
  const states = (events: readonly WorkerEvent[]) =>
    eventsOf(events, 'test-end').map((event) => event.result.state)

  it('loads a module whose exports throw on every read, and the files pass', async () => {
    const p = await project({
      'revoked.js': revoked,
      'a.test.js': "require('./revoked.js')\ntest('a', () => {})",
      'b.test.js': "test('b', () => { require('./revoked.js') })",
    })
    const config = runtimeConfig(p.dir)
    const run = await runJobs({
      config,
      isolation: 'none',
      jobs: [runtimeJob(config, p.path('a.test.js')), runtimeJob(config, p.path('b.test.js'))],
    })
    expect(eventsOf(run.events, 'unhandled-error')).toEqual([])
    expect(states(run.events)).toEqual(['pass', 'pass'])
  })

  it('loads such a module first between two files, and the next file passes', async () => {
    const p = await project({
      'revoked.js': revoked,
      // Loaded after the file's teardown, before the next file begins.
      'a.test.js':
        "test('a', () => {})\nafterAll(() => { setImmediate(() => require('./revoked.js')) })",
      'b.test.js': "test('b', () => { require('./revoked.js') })",
    })
    const config = runtimeConfig(p.dir)
    const run = await runJobs({
      config,
      isolation: 'none',
      jobs: [runtimeJob(config, p.path('a.test.js')), runtimeJob(config, p.path('b.test.js'))],
    })
    expect(eventsOf(run.events, 'unhandled-error')).toEqual([])
    expect(states(run.events)).toEqual(['pass', 'pass'])
  })

  it('says nothing of a key a package adds to a built-in as it loads', async () => {
    const p = await project({
      'node_modules/metadata/package.json': JSON.stringify({ name: 'metadata', main: 'index.js' }),
      'node_modules/metadata/index.js': 'Reflect.__b29bDefineMetadata = function () {}',
      'a.test.js': "require('metadata')\ntest('a', () => {})",
      'b.test.js': "test('b', () => {})",
    })
    const config = runtimeConfig(p.dir)
    try {
      const run = await runJobs({
        config,
        isolation: 'none',
        jobs: [runtimeJob(config, p.path('a.test.js')), runtimeJob(config, p.path('b.test.js'))],
      })
      expect(states(run.events)).toEqual(['pass', 'pass'])
      expect(warnings(run.events)).toEqual([])
    } finally {
      Reflect.deleteProperty(Reflect, '__b29bDefineMetadata')
    }
  })

  it('reads a global a file leaves as undefined as the absent key it began as', async () => {
    const p = await project({
      'a.test.js': [
        'beforeAll(() => { globalThis.__b29bActEnvironment = true })',
        "test('a', () => {})",
        'afterAll(() => { globalThis.__b29bActEnvironment = undefined })',
      ].join('\n'),
      'b.test.js': "test('b', () => {})",
    })
    const config = runtimeConfig(p.dir)
    try {
      const run = await runJobs({
        config,
        isolation: 'none',
        jobs: [runtimeJob(config, p.path('a.test.js')), runtimeJob(config, p.path('b.test.js'))],
      })
      expect(warnings(run.events)).toEqual([])
    } finally {
      Reflect.deleteProperty(globalThis, '__b29bActEnvironment')
    }
  })

  it('never advises isolation registry for a built-in, which it does not isolate', async () => {
    const p = await project({
      'a.test.js': "Array.prototype.__b29bPatched = 1\ntest('a', () => {})",
      'b.test.js': "test('b', () => {})",
    })
    const config = runtimeConfig(p.dir)
    try {
      const run = await runJobs({
        config,
        isolation: 'none',
        jobs: [runtimeJob(config, p.path('a.test.js')), runtimeJob(config, p.path('b.test.js'))],
      })
      const [warning] = warnings(run.events)
      expect(warning?.text).toContain('Array.prototype.__b29bPatched')
      expect(warning?.text).not.toContain("isolation 'registry'")
    } finally {
      Reflect.deleteProperty(Array.prototype, '__b29bPatched')
    }
  })

  it('looks at no earlier test file and into no proxy', async () => {
    const p = await project({
      // Each listing of the proxy's keys is counted.
      'a.test.js': [
        'globalThis.__b29bWalks = 0',
        'exports.watched = new Proxy({}, { ownKeys(target) { globalThis.__b29bWalks++; return Reflect.ownKeys(target) } })',
        "test('a', () => {})",
      ].join('\n'),
      'b.test.js': "test('b', () => {})",
      'c.test.js': "test('c', () => {})",
      'd.test.js': "test('d', () => { __trace.push('walks=' + globalThis.__b29bWalks) })",
    })
    const config = runtimeConfig(p.dir)
    const trace: string[] = []
    try {
      await runJobs({
        config,
        isolation: 'none',
        trace,
        jobs: ['a', 'b', 'c', 'd'].map((name) => runtimeJob(config, p.path(`${name}.test.js`))),
      })
      expect(trace).toContain('walks=0')
    } finally {
      Reflect.deleteProperty(globalThis, '__b29bWalks')
    }
  })
})

describe('shared state under the native engine', () => {
  // Node's own import() loads every module and tells no one which ones a package's first load
  // wrote, and the advice (isolation 'registry') has no meaning there: jest-light-runner, whose runs
  // the engine follows, says nothing either. Forked, so Node's import() is the worker's own.
  it('is not checked: a file that leaves a global behind gets no warning', async () => {
    // b reads nothing back: a forked worker has no `__trace`.
    const p = await project({ ...files, 'b.test.js': "test('b', () => {})" })
    const config = runtimeConfig(p.dir, { policy: runtimePolicy({ module: { engine: 'native' } }) })
    const run = await runJobs({
      pool: 'forks',
      config,
      isolation: 'none',
      jobs: [runtimeJob(config, p.path('a.test.js')), runtimeJob(config, p.path('b.test.js'))],
    })
    expect(eventsOf(run.events, 'test-end').map((event) => event.result.state)).toEqual([
      'pass',
      'pass',
    ])
    expect(warnings(run.events)).toEqual([])
  })
})
