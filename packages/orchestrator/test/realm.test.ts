// The `realm` tier through the real worker runtime: each file runs in a vm context of its own,
// which its environment makes (`fixtures/runtime-env.ts`'s `contextEnvironment`). The worker fixes the
// tier once as it boots; the loader evaluates the file's modules in that context.
import assert from 'node:assert/strict'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { PROCESS_SLOTS } from '@provino/orchestrator/worker'
import type { SerializedProjectConfig, WorkerEvent } from '@provino/types'
import { afterAll, describe, it } from 'provino'
import {
  eventsOf,
  fixture,
  runJobs,
  runtimeConfig,
  runtimeJob,
  runtimePolicy,
  trackedProjects,
} from './support.ts'

const project = trackedProjects(afterAll)

type RealmProbe = Record<string, unknown>

/** A project config whose environment makes a vm context per file under `realm`. */
/** The key jest-environment-node's constructor defines on the runner's own global. */
const DELETION_MODE = 'Symbol($$jest-deletion-mode) data'

/** The recording environment that makes a vm context per file under `realm`. */
function realmEnvironmentRef(): SerializedProjectConfig['environment'] {
  return { module: fixture('runtime-env.ts').href, export: 'contextEnvironment', options: {} }
}

function realmConfig(
  rootDir: string,
  overrides: Partial<SerializedProjectConfig> = {},
): SerializedProjectConfig {
  return runtimeConfig(rootDir, {
    environment: realmEnvironmentRef(),
    ...overrides,
  })
}

/** Runs `files`' test files (`*.test.js`, in name order) at `realm`, inline, with a probe list. */
async function runRealm(
  files: Readonly<Record<string, string>>,
  overrides: (dir: string) => Partial<SerializedProjectConfig> = () => ({}),
  probeFields: Readonly<Record<string, unknown>> = {},
): Promise<{ probes: RealmProbe[]; trace: string[]; events: readonly WorkerEvent[] }> {
  const p = await project(files)
  const config = realmConfig(p.dir, overrides(p.dir))
  const jobs = Object.keys(files)
    .filter((name) => name.endsWith('.test.js'))
    .sort()
    .map((name) => runtimeJob(config, p.path(name)))
  const probes: RealmProbe[] = Object.assign([], probeFields)
  const trace: string[] = []
  Reflect.set(globalThis, '__realm', probes)
  try {
    const run = await runJobs({ config, isolation: 'realm', trace, jobs })
    return { probes, trace, events: run.events }
  } finally {
    Reflect.deleteProperty(globalThis, '__realm')
  }
}

/** The probes as worker-realm objects: a context's own objects never deep-equal the worker's. */
const plain = (probes: readonly RealmProbe[]): RealmProbe[] => probes.map((probe) => ({ ...probe }))

const failures = (events: readonly WorkerEvent[]): unknown[] => [
  ...eventsOf(events, 'unhandled-error').map((event) => event.error.message),
  ...eventsOf(events, 'test-end')
    .filter((event) => event.result.state !== 'pass')
    .map((event) => event.result.errors),
]

/** The worker global's own keys, by name and kind, as a list to compare. */
function ownKeysOf(target: object): string[] {
  return Reflect.ownKeys(target).map((key) => {
    const descriptor = Reflect.getOwnPropertyDescriptor(target, key)
    const kind = descriptor !== undefined && 'value' in descriptor ? 'data' : 'accessor'
    return `${String(key)} ${kind}`
  })
}

describe('the realm tier', () => {
  it("runs two files in two realms, neither the worker's", async () => {
    const file = (name: string) =>
      `__realm.push({ name: '${name}', global: globalThis, Array, list: [] })\ntest('t', () => {})`
    const { probes, events } = await runRealm({ 'a.test.js': file('a'), 'b.test.js': file('b') })
    assert.deepEqual(failures(events), [])
    const [a, b] = probes
    assert.ok(a !== undefined && b !== undefined)
    assert.notEqual(a.global, globalThis)
    assert.notEqual(a.global, b.global)
    assert.notEqual(a.Array, Array)
    assert.notEqual(a.Array, b.Array)
    // A literal in a file's module is its own realm's.
    assert.equal((a.list as object).constructor, a.Array)
  })

  it("leaves the worker's global as it found it: a file's writes stay in its context", async () => {
    const before = ownKeysOf(globalThis)
    const file = [
      'globalThis.leakedByFile = 1',
      'Array.prototype.patchedByFile = 1',
      '__realm.push({ sees: typeof leakedByFile, patched: [].patchedByFile })',
      "test('t', () => {})",
    ].join('\n')
    const { probes, events } = await runRealm(
      {
        'a.test.js': file,
        'b.test.js':
          "__realm.push({ sees: typeof leakedByFile, patched: [].patchedByFile })\ntest('t', () => {})",
      },
      // The environment, as jest-environment-node's constructor does, marks the worker's global.
      () => ({ environment: { ...realmEnvironmentRef(), options: { deletionMode: true } } }),
    )
    assert.deepEqual(failures(events), [])
    assert.deepEqual(plain(probes), [
      { sees: 'number', patched: 1 },
      { sees: 'undefined', patched: undefined },
    ])
    assert.equal(Reflect.get(Array.prototype, 'patchedByFile'), undefined)
    // The run's own probe list is gone again; every other key is as it was, but the deletion mode
    // a Jest environment class leaves on the worker's global as it is built (as in Jest's runner).
    try {
      assert.equal(Reflect.get(globalThis, Symbol.for('$$jest-deletion-mode')), 'soft')
      assert.deepEqual(
        ownKeysOf(globalThis).filter((key) => key !== DELETION_MODE),
        before.filter((key) => key !== DELETION_MODE),
      )
    } finally {
      Reflect.deleteProperty(globalThis, Symbol.for('$$jest-deletion-mode'))
    }
  })

  it('installs the globals and runs the setup files in the context', async () => {
    const { probes, events } = await runRealm(
      {
        'setup.js': 'globalThis.fromSetup = Array',
        'a.test.js': [
          '__realm.push({ setup: fromSetup === Array, test: typeof test, expect: typeof expect, global: global === globalThis })',
          "test('t', () => { expect(1).toBe(1) })",
        ].join('\n'),
      },
      (dir) => ({ setupFiles: [`${dir}/setup.js`] }),
    )
    assert.deepEqual(failures(events), [])
    assert.deepEqual(plain(probes), [
      { setup: true, test: 'function', expect: 'function', global: true },
    ])
  })

  it("tells the dialect each file's global, once, before the file runs, and answers it as the file's realm", async () => {
    const file = [
      '__realm.push({ heard: globalThis.__heardRealm, atLoad: fileRealm(globalThis) })',
      "test('t', () => { __realm.push({ inTest: fileRealm(globalThis) }) })",
    ].join('\n')
    const { probes, events } = await runRealm({ 'a.test.js': file, 'b.test.js': file })
    assert.deepEqual(failures(events), [])
    assert.deepEqual(plain(probes), [
      { heard: 1, atLoad: 'self' },
      { inTest: 'self' },
      { heard: 1, atLoad: 'self' },
      { inTest: 'self' },
    ])
  })

  it("puts the worker's process-wide slots on the file's global (the matcher registry, the lazy runtime)", async () => {
    const file = [
      'const { slotKeys, workerGlobal } = __realm',
      'const kindOf = (key) =>',
      "  globalThis[key] === undefined ? 'absent' : globalThis[key] === workerGlobal[key] ? 'same' : 'other'",
      '__realm.push({ slots: slotKeys.map(kindOf).join() })',
      "test('t', () => {})",
    ].join('\n')
    const { probes, events } = await runRealm({ 'a.test.js': file }, () => ({}), {
      slotKeys: PROCESS_SLOTS,
      workerGlobal: globalThis,
    })
    assert.deepEqual(failures(events), [])
    // The matcher slot and the lazy runtime are the worker's; no native API is installed here.
    assert.deepEqual(plain(probes), [{ slots: 'same,same,absent' }])
  })

  it("counts a test's assertions across the context's own promises", async () => {
    const { events } = await runRealm({
      'a.test.js': [
        "test('awaits', async () => {",
        '  expect.assertions(3)',
        '  expect(1).toBe(1)',
        '  await Promise.resolve()',
        '  expect(2).toBe(2)',
        '  await new Promise((resolve) => setTimeout(resolve, 1))',
        '  expect(3).toBe(3)',
        '})',
      ].join('\n'),
    })
    assert.deepEqual(failures(events), [])
    assert.deepEqual(
      eventsOf(events, 'test-end').map((event) => event.result.passingAssertions),
      [3],
    )
  })

  it("installs the fake clock on the file's global, not the worker's", async () => {
    const workerTimeout = setTimeout
    const { probes, events } = await runRealm(
      {
        'a.test.js': [
          "__realm.push({ fake: typeof setTimeout.clock === 'object' })",
          "test('t', () => {})",
        ].join('\n'),
      },
      () => ({ policy: runtimePolicy({ timers: { enableGlobally: true } }) }),
    )
    assert.deepEqual(failures(events), [])
    assert.deepEqual(plain(probes), [{ fake: true }])
    assert.equal(setTimeout, workerTimeout)
  })

  it("sets the policy's stack depth on the context's own Error, for each file", async () => {
    const file = [
      'const before = Error.stackTraceLimit',
      'Error.stackTraceLimit = 5',
      '__realm.push({ before })',
      "test('t', () => {})",
    ].join('\n')
    const { probes, events } = await runRealm({ 'a.test.js': file, 'b.test.js': file }, () => ({
      policy: runtimePolicy({ orchestrator: { stackTraceLimit: 100 } }),
    }))
    assert.deepEqual(failures(events), [])
    assert.deepEqual(
      probes.map((probe) => probe.before),
      [100, 100],
    )
  })

  it("maps a context error's stack to the file's own lines", async () => {
    const { events } = await runRealm({
      'a.test.js': ["test('fails', () => {", "  throw new Error('boom')", '})'].join('\n'),
    })
    const [ended] = eventsOf(events, 'test-end')
    const stack = String(ended?.result.errors[0]?.stack)
    assert.match(stack, /boom/)
    assert.match(stack, /a\.test\.js:2:/)
  })

  it("hands a file's console to its context and leaves the worker's alone", async () => {
    const workerConsole = console
    const { probes, events } = await runRealm({
      'a.test.js': [
        "const vm = require('vm')",
        "__realm.push({ mainIsFiles: vm.runInThisContext('console') === console })",
        "test('logs', () => { console.log('from the context') })",
      ].join('\n'),
    })
    assert.deepEqual(failures(events), [])
    assert.deepEqual(plain(probes), [{ mainIsFiles: false }])
    assert.equal(console, workerConsole)
    const [logged] = eventsOf(events, 'console')
    assert.equal(logged?.text, 'from the context\n')
    assert.notEqual(logged?.taskId, null)
  })

  it("makes a failure that lands after the file's teardown, in the file's async work, of the file's realm", async () => {
    const gate = Promise.withResolvers<void>()
    const done = Promise.withResolvers<void>()
    const { probes, events } = await runRealm(
      {
        'a.test.js': [
          "test('leaves work behind', () => {",
          '  __realm.gate.then(() => {',
          '    try {',
          '      expect(1).toBe(2)',
          '    } catch (error) {',
          '      __realm.push({ ownError: error instanceof Error, ownResult: error.matcherResult instanceof Object })',
          '    }',
          '    __realm.done()',
          '  })',
          '})',
        ].join('\n'),
      },
      () => ({}),
      { gate: gate.promise, done: done.resolve },
    )
    assert.deepEqual(failures(events), [])
    gate.resolve()
    await done.promise
    assert.deepEqual(plain(probes), [{ ownError: true, ownResult: true }])
  })

  it('--detectLeaks: a clean realm file is no leak', async () => {
    const p = await project({
      'a.test.js': "test('t', () => {})",
      'b.test.js': "test('t', () => {})",
    })
    const config = realmConfig(p.dir)
    const jobs = ['a', 'b'].map((name) => ({
      ...runtimeJob(config, p.path(`${name}.test.js`)),
      detectLeaks: true as const,
    }))
    const run = await runJobs({ pool: 'forks', config, isolation: 'realm', jobs })
    assert.deepEqual(
      run.done.map((done) => done.leaks),
      [undefined, undefined],
    )
  })

  it('leaves at most 2 contexts alive after 100 files and a collection', async () => {
    const contexts: WeakRef<object>[] = []
    Reflect.set(globalThis, '__contexts', contexts)
    try {
      const files = Object.fromEntries(
        Array.from({ length: 100 }, (_, index) => [
          `f${String(index).padStart(3, '0')}.test.js`,
          "test('t', () => { expect([1].length).toBe(1) })",
        ]),
      )
      const { events } = await runRealm(files)
      assert.deepEqual(failures(events), [])
    } finally {
      Reflect.deleteProperty(globalThis, '__contexts')
    }
    assert.equal(contexts.length, 100)
    setFlagsFromString('--expose-gc')
    const gc = runInNewContext('gc') as () => void
    for (let round = 0; round < 3; round++) {
      await new Promise((resolve) => setImmediate(resolve))
      gc()
    }
    const alive = contexts.filter((ref) => ref.deref() !== undefined).length
    assert.ok(alive <= 2, `${alive} contexts still alive`)
  })

  for (const pool of ['forks', 'threads'] as const) {
    it(`runs on ${pool}`, async () => {
      const p = await project({
        'a.test.js':
          "test('own realm', () => { expect(Object.getPrototypeOf([]) === Array.prototype).toBe(true); expect(require('vm').runInThisContext('Array') === Array).toBe(false) })",
        'b.test.js': "test('also', () => { expect(typeof expect).toBe('function') })",
      })
      const config = realmConfig(p.dir)
      const run = await runJobs({
        pool,
        config,
        isolation: 'realm',
        jobs: ['a', 'b'].map((name) => runtimeJob(config, p.path(`${name}.test.js`))),
      })
      assert.deepEqual(failures(run.events), [])
      assert.deepEqual(
        eventsOf(run.events, 'test-end').map((event) => event.result.state),
        ['pass', 'pass'],
      )
    })
  }

  for (const pool of ['forks', 'threads'] as const) {
    it(`captures a file's stream writes and console on ${pool}, leaving the worker's console alone`, async () => {
      const p = await project({
        'a.test.js': [
          "const vm = require('vm')",
          "test('writes', () => {",
          "  process.stdout.write('raw out\\n')",
          "  process.stderr.write('raw err\\n')",
          "  console.log('from the context')",
          "  expect(vm.runInThisContext('console') === console).toBe(false)",
          '})',
        ].join('\n'),
      })
      const config = realmConfig(p.dir)
      const run = await runJobs({
        pool,
        config,
        isolation: 'realm',
        jobs: [runtimeJob(config, p.path('a.test.js'))],
      })
      assert.deepEqual(failures(run.events), [])
      const logged = eventsOf(run.events, 'console').map((event) => ({
        stream: event.stream,
        text: event.text,
        level: event.level,
        inTest: event.taskId !== null,
      }))
      assert.deepEqual(logged, [
        { stream: 'stdout', text: 'raw out\n', level: null, inTest: true },
        { stream: 'stderr', text: 'raw err\n', level: null, inTest: true },
        { stream: 'stdout', text: 'from the context\n', level: 'log', inTest: true },
      ])
    })
  }

  it("runs a file raised to process at its project's realm tier", async () => {
    const p = await project({
      'a.test.js':
        "test('own realm', () => { expect(require('vm').runInThisContext('Array') === Array).toBe(false) })",
    })
    const config = realmConfig(p.dir)
    const run = await runJobs({
      config,
      isolation: 'process',
      processFileTier: 'realm',
      jobs: [runtimeJob(config, p.path('a.test.js'))],
    })
    assert.deepEqual(failures(run.events), [])
    assert.deepEqual(
      eventsOf(run.events, 'test-end').map((event) => event.result.state),
      ['pass'],
    )
  })

  describe('a Node immediate a file leaves pending, under nodeImmediatesAtTeardown drain', () => {
    // `node:timers`' own `setImmediate`, which no wrapper on the file's global sees.
    const late = [
      "import { setImmediate as later } from 'node:timers'",
      "later(() => __trace.push('immediate'))",
      "test('t', () => {})",
    ].join('\n')
    const drain = (): SerializedProjectConfig['policy'] =>
      runtimePolicy({ orchestrator: { nodeImmediatesAtTeardown: 'drain' } })

    it("runs after the environment's teardown at realm, as the late immediate does in Jest", async () => {
      const { trace, events } = await runRealm({ 'a.test.js': late }, () => ({ policy: drain() }))
      assert.deepEqual(failures(events), [])
      assert.deepEqual(
        trace.filter((step) => step.startsWith('env:teardown') || step === 'immediate'),
        ['env:teardown context a.test.js', 'immediate'],
      )
    })

    it("still runs before the environment's teardown at registry", async () => {
      const p = await project({ 'a.test.js': late })
      const config = runtimeConfig(p.dir, { policy: drain() })
      const trace: string[] = []
      const run = await runJobs({
        config,
        isolation: 'registry',
        trace,
        jobs: [runtimeJob(config, p.path('a.test.js'))],
      })
      assert.deepEqual(failures(run.events), [])
      assert.deepEqual(
        trace.filter((step) => step.startsWith('env:teardown') || step === 'immediate'),
        ['immediate', trace.find((step) => step.startsWith('env:teardown'))],
      )
    })
  })
})
