// B29b (D223): under isolation `none` a file that leaves state in the worker's shared global or
// shared modules, which the next file starts with, gets one warning; under `registry` nothing is
// shared, so nothing is checked. Inline workers over the real entry (`runJobs`).
import type { WorkerEvent } from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import { eventsOf, runJobs, runtimeConfig, runtimeJob, trackedProjects } from './support.ts'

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
