// The `realm` tier through the real worker runtime: each file runs in a vm context of its own,
// which its environment makes (`fixtures/runtime-env.ts`'s `contextEnvironment`). The worker fixes the
// tier once as it boots; the loader evaluates the file's modules in that context.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { connectWorker, transportFor } from '@provino/orchestrator'
import { PROCESS_SLOTS } from '@provino/orchestrator/worker'
import type {
  FileJob,
  IsolationTier,
  SerializedProjectConfig,
  WorkerEvent,
  WorkerExit,
  WorkerProject,
} from '@provino/types'
import { afterAll, describe, it } from 'provino'
import {
  Collect,
  eventsOf,
  fixture,
  initFor,
  jobOf,
  methods,
  RUNTIME_ENTRY,
  realmEnvironmentRef,
  runJobs,
  runtimeConfig,
  runtimeJob,
  runtimePolicy,
  trackedProjects,
} from './support.ts'

const project = trackedProjects(afterAll)
const execFileAsync = promisify(execFile)

type RealmProbe = Record<string, unknown>

/** The key jest-environment-node's constructor defines on the runner's own global. */
const DELETION_MODE = 'Symbol($$jest-deletion-mode) data'

/** A project config whose environment makes a vm context per file under `realm`. */
function realmConfig(
  rootDir: string,
  overrides: Partial<SerializedProjectConfig> = {},
): SerializedProjectConfig {
  return runtimeConfig(rootDir, {
    environment: realmEnvironmentRef(),
    ...overrides,
  })
}

/**
 * Several projects for one worker (`runRealm`): the projects over the files' directory, the first
 * the one the worker starts with, and the jobs, each made by `job` from a project's identity and a
 * file's name; `beforeJob` runs before each is sent. `isolation` defaults to `realm`.
 */
interface RealmProjects {
  readonly projects: (dir: string) => readonly [WorkerProject, ...WorkerProject[]]
  readonly jobs: (
    job: (identity: string, file: string) => FileJob,
    path: (name: string) => string,
  ) => readonly FileJob[]
  readonly beforeJob?: (index: number, path: (name: string) => string) => void | Promise<void>
  readonly isolation?: IsolationTier
}

/**
 * Runs `files`' test files (`*.test.js`, in name order) at `realm`, inline, with a probe list
 * (`globalThis.__realm`, holding `probeFields`): one project over the files, or with `projects`,
 * several in one worker, running the jobs they give.
 */
async function runRealm(
  files: Readonly<Record<string, string>>,
  overrides: (dir: string) => Partial<SerializedProjectConfig> = () => ({}),
  options: {
    readonly probeFields?: Readonly<Record<string, unknown>>
  } & Partial<RealmProjects> = {},
): Promise<{
  probes: RealmProbe[]
  trace: string[]
  events: readonly WorkerEvent[]
  exit: WorkerExit
  jobs: readonly FileJob[]
}> {
  const p = await project(files)
  const probes: RealmProbe[] = Object.assign([], options.probeFields ?? {})
  const trace: string[] = []
  Reflect.set(globalThis, '__realm', probes)
  try {
    if (options.projects !== undefined && options.jobs !== undefined) {
      const projects = options.projects(p.dir)
      const job = (identity: string, file: string): FileJob => {
        const owner = projects.find((candidate) => candidate.identity === identity)
        if (owner === undefined) throw new Error(`no project ${identity}`)
        return jobOf(owner, p.path(file))
      }
      const jobs = options.jobs(job, p.path)
      const { beforeJob } = options
      const run = await runJobs({
        projects,
        isolation: options.isolation ?? 'realm',
        trace,
        jobs,
        ...(beforeJob === undefined ? {} : { beforeJob: (index) => beforeJob(index, p.path) }),
      })
      return { probes, trace, events: run.events, exit: run.exit, jobs }
    }
    const config = realmConfig(p.dir, overrides(p.dir))
    const jobs = Object.keys(files)
      .filter((name) => name.endsWith('.test.js'))
      .sort()
      .map((name) => runtimeJob(config, p.path(name)))
    const run = await runJobs({ config, isolation: 'realm', trace, jobs })
    return { probes, trace, events: run.events, exit: run.exit, jobs }
  } finally {
    Reflect.deleteProperty(globalThis, '__realm')
  }
}

/**
 * Runs `body` with this process's late errors going to the `process` the worker under test listens
 * on. That is this file's own copy (the runner gives each file one), whose listeners Node never
 * calls: without this the runner's worker would hear the error in its place.
 */
async function hearingLateErrors<T>(body: () => Promise<T>): Promise<T> {
  const real = createRequire(import.meta.url)('node:process') as NodeJS.Process
  if (real === process) return body()
  const outer = real.listeners('uncaughtException')
  const forward = (error: Error): void => void process.emit('uncaughtException', error)
  real.removeAllListeners('uncaughtException')
  real.on('uncaughtException', forward)
  try {
    return await body()
  } finally {
    real.removeListener('uncaughtException', forward)
    for (const listener of outer) real.on('uncaughtException', listener)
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

/** A file that checks the console it got is untouched, then writes onto it and never restores it. */
const consoleWriter = (file: string): string =>
  [
    '__realm.push({',
    `  file: '${file}',`,
    '  stubbed: console.warn.stubbedBy ?? null,',
    "  marker: '__marker' in console,",
    "  ownMethods: ['log', 'warn', 'error'].every((name) => typeof { ...console }[name] === 'function'),",
    '})',
    'const stub = () => {}',
    `stub.stubbedBy = '${file}'`,
    'console.warn = stub',
    'console.__marker = 1',
    "test('t', () => {})",
  ].join('\n')

/** What each file saw of its console: none got another file's writes. */
const pristine = (file: string) => ({ file, stubbed: null, marker: false, ownMethods: true })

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
      probeFields: { slotKeys: PROCESS_SLOTS, workerGlobal: globalThis },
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

  it('gives each file a console of its own: what one file writes onto it no later file sees', async () => {
    const { probes, events } = await runRealm({
      'a.test.js': consoleWriter('a'),
      'b.test.js': consoleWriter('b'),
    })
    assert.deepEqual(failures(events), [])
    assert.deepEqual(plain(probes), [pristine('a'), pristine('b')])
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
      { probeFields: { gate: gate.promise, done: done.resolve } },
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

describe('several projects in one worker at the realm tier', () => {
  /** A project of the shared directory: its own setup file, globals, environment mark and serializer. */
  function projectOf(
    dir: string,
    name: 'a' | 'b',
    overrides: Partial<SerializedProjectConfig> = {},
  ): WorkerProject {
    const base = realmConfig(dir)
    const config = realmConfig(dir, {
      name,
      setupFiles: [join(dir, `setup-${name}.js`)],
      globalValues: { configValue: name },
      environment: { ...realmEnvironmentRef(), options: { mark: name } },
      // Only A's globals factory extends `expect`.
      ...(name === 'a'
        ? {
            globals: {
              module: fixture('runtime-globals.ts').href,
              export: 'extendingGlobals',
            } as SerializedProjectConfig['globals'],
          }
        : {}),
      policy: {
        ...base.policy,
        snapshot: { ...base.policy.snapshot, serializers: [join(dir, `serializer-${name}.js`)] },
        mock: {
          ...base.policy.mock,
          between: { ...base.policy.mock.between, clear: name === 'a' },
        },
      },
      ...overrides,
    })
    return { identity: name, config, provided: {} }
  }

  /** Each project's files: what a file sees, pushed to the probe list. */
  const files = (): Record<string, string> => {
    const probe = (file: string) =>
      [
        'traceMockCleanup()',
        `__realm.push({ file: '${file}', setup: globalThis.fromSetup, value: globalThis.configValue, env: globalThis.__envMark, extended: typeof expect('x').toBeFromFactory })`,
        "test('t', () => {})",
      ].join('\n')
    return {
      'setup-a.js': "globalThis.fromSetup = 'a'",
      'setup-b.js': "globalThis.fromSetup = 'b'",
      'serializer-a.js':
        "__trace.push('serializer a')\nmodule.exports = { test: () => false, serialize: () => '' }",
      'serializer-b.js':
        "__trace.push('serializer b')\nmodule.exports = { test: () => false, serialize: () => '' }",
      'a1.test.js': probe('a1'),
      'b1.test.js': probe('b1'),
      'a2.test.js': probe('a2'),
      'b2.test.js': probe('b2'),
    }
  }

  /** What the process holds that a worker installs process-wide, to compare before and after. */
  const processState = () => ({
    slots: PROCESS_SLOTS.map((key) => Reflect.getOwnPropertyDescriptor(globalThis, key)),
    formatter: Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace'),
    listeners: ['uncaughtException', 'unhandledRejection', 'rejectionHandled'].map((event) =>
      process.rawListeners(event),
    ),
  })

  /** Projects a and b over the shared directory, as `projectOf` makes them. */
  const ab =
    (overrides: { readonly b?: Partial<SerializedProjectConfig> } = {}) =>
    (dir: string): readonly [WorkerProject, ...WorkerProject[]] => [
      projectOf(dir, 'a'),
      projectOf(dir, 'b', overrides.b),
    ]

  /** a1, b1, a2, b2, in that order. */
  const alternating: RealmProjects['jobs'] = (job) => [
    job('a', 'a1.test.js'),
    job('b', 'b1.test.js'),
    job('a', 'a2.test.js'),
    job('b', 'b2.test.js'),
  ]

  it("gives each project's files only that project's setup, globals, environment, matchers, serializers and mock cleanup", async () => {
    const before = processState()
    const { probes, trace, events, exit } = await runRealm(files(), undefined, {
      projects: ab(),
      jobs: alternating,
    })
    assert.deepEqual(failures(events), [])
    assert.deepEqual(exit, { type: 'exit', code: 0 })
    const own = (name: string) => ({
      setup: name,
      value: name,
      env: name,
      extended: name === 'a' ? 'function' : 'undefined',
    })
    assert.deepEqual(plain(probes), [
      { file: 'a1', ...own('a') },
      { file: 'b1', ...own('b') },
      { file: 'a2', ...own('a') },
      { file: 'b2', ...own('b') },
    ])
    assert.deepEqual(
      trace.filter((step) => step.startsWith('serializer')),
      ['serializer a', 'serializer b', 'serializer a', 'serializer b'],
    )
    const cleanups = trace.filter((step) => step.startsWith('mocks:between'))
    assert.equal(cleanups.length, 4)
    assert.equal(cleanups[0], cleanups[2])
    assert.equal(cleanups[1], cleanups[3])
    assert.match(cleanups[0] ?? '', /"clear":true/)
    assert.match(cleanups[1] ?? '', /"clear":false/)
    // Stopped, the worker leaves the slots, the stack formatter and the error listeners as found.
    assert.deepEqual(processState(), before)
  })

  it('gives each file of each project a console of its own', async () => {
    const { probes, events } = await runRealm(
      {
        'a1.test.js': consoleWriter('a1'),
        'b1.test.js': consoleWriter('b1'),
        'a2.test.js': consoleWriter('a2'),
      },
      undefined,
      {
        projects: (dir) => [
          { identity: 'a', config: realmConfig(dir, { name: 'a' }), provided: {} },
          { identity: 'b', config: realmConfig(dir, { name: 'b' }), provided: {} },
        ],
        jobs: (job) => [job('a', 'a1.test.js'), job('b', 'b1.test.js'), job('a', 'a2.test.js')],
      },
    )
    assert.deepEqual(failures(events), [])
    assert.deepEqual(plain(probes), [pristine('a1'), pristine('b1'), pristine('a2')])
  })

  it('fails only the files of a project whose environment cannot load', async () => {
    const { events, exit, jobs } = await runRealm(files(), undefined, {
      projects: ab({
        b: {
          environment: {
            module: fixture('runtime-env.ts').href,
            export: 'notAnEnvironment',
            options: {},
          },
        },
      }),
      jobs: alternating,
    })
    const passed = eventsOf(events, 'test-end').map((event) => event.result.state)
    assert.deepEqual(passed, ['pass', 'pass'])
    assert.deepEqual(
      eventsOf(events, 'unhandled-error').map((event) => [event.ownerId, event.error.code]),
      [
        [jobs[1]?.fileId, 'ORCH_BAD_ENVIRONMENT'],
        [jobs[3]?.fileId, 'ORCH_BAD_ENVIRONMENT'],
      ],
    )
    assert.deepEqual(exit, { type: 'exit', code: 0 })
  })

  it("never charges an error that one project's leftover work throws to another project's test", async () => {
    const { events } = await hearingLateErrors(() =>
      runRealm(
        {
          ...files(),
          // A's test leaves work behind that throws once B's test lets it go.
          'a1.test.js': [
            "test('a', () => {",
            '  const gate = new Promise((resolve) => { __realm.release = resolve })',
            "  gate.then(() => { setTimeout(() => { throw new Error('late from a') }) })",
            '})',
          ].join('\n'),
          'b1.test.js': [
            "test('b', async () => {",
            '  __realm.release()',
            '  await new Promise((resolve) => setTimeout(resolve))',
            '  await new Promise((resolve) => setTimeout(resolve))',
            '})',
          ].join('\n'),
        },
        undefined,
        {
          projects: ab(),
          jobs: (job) => [job('a', 'a1.test.js'), job('b', 'b1.test.js')],
        },
      ),
    )
    const ends = eventsOf(events, 'test-end')
    assert.deepEqual(
      ends.map((event) => event.result.state),
      ['pass', 'pass'],
    )
    // The error was reported, never as B's test's.
    const late = eventsOf(events, 'unhandled-error').filter(
      (event) => event.error.message === 'late from a',
    )
    assert.equal(late.length, 1)
    assert.notEqual(late[0]?.ownerId, ends[1]?.id)
  })

  it("drops a changed module from every project's loader", async () => {
    const reads = (file: string) =>
      `__realm.push({ file: '${file}', value: require('./value.js') })\ntest('t', () => {})`
    const { probes, events } = await runRealm(
      {
        ...files(),
        'value.js': "module.exports = 'old'",
        'a1.test.js': reads('a1'),
        'b1.test.js': reads('b1'),
        'a2.test.js': reads('a2'),
        'b2.test.js': reads('b2'),
      },
      undefined,
      {
        projects: ab(),
        jobs: (job, path) => [
          job('a', 'a1.test.js'),
          job('b', 'b1.test.js'),
          // The watch session tells a worker once, with its next file, whatever project that is.
          { ...job('a', 'a2.test.js'), staleModules: [path('value.js')] },
          job('b', 'b2.test.js'),
        ],
        beforeJob: async (index, path) => {
          if (index === 2) await writeFile(path('value.js'), "module.exports = 'new'")
        },
      },
    )
    assert.deepEqual(failures(events), [])
    assert.deepEqual(plain(probes), [
      { file: 'a1', value: 'old' },
      { file: 'b1', value: 'old' },
      { file: 'a2', value: 'new' },
      { file: 'b2', value: 'new' },
    ])
  })

  it('refuses a file of another project below the realm tier', async () => {
    const { events } = await runRealm(files(), undefined, {
      isolation: 'registry',
      projects: (dir) => [
        { identity: 'a', config: runtimeConfig(dir, { name: 'a' }), provided: {} },
        { identity: 'b', config: runtimeConfig(dir, { name: 'b' }), provided: {} },
      ],
      jobs: (job) => [job('b', 'b1.test.js')],
    })
    assert.deepEqual(
      eventsOf(events, 'unhandled-error').map((event) => event.error.code),
      ['ORCH_BAD_JOB'],
    )
  })
})

describe("one project's late errors while another boots, at the realm tier", () => {
  /** a's test leaves two pieces of work that throw once released: one by b's table, one later. */
  const A1 = [
    "test('a', () => {",
    "  new Promise((resolve) => { __realm.release = resolve }).then(() => setTimeout(() => { throw new Error('late from a while b boots') }))",
    "  new Promise((resolve) => { __realm.release2 = resolve }).then(() => setTimeout(() => { throw new Error('late from a after b failed') }))",
    '})',
  ].join('\n')

  /** b's matcher table: it lets a's first leftover go, waits, then is a table (`slow`) or not (`fails`). */
  const tableB = (mode: 'slow' | 'fails'): string =>
    [
      `import { testTable as real } from ${JSON.stringify(fixture('runtime-table.ts').href)}`,
      'globalThis.__realm.release()',
      'await new Promise((resolve) => setTimeout(resolve, 20))',
      `const chosen = ${mode === 'slow' ? 'real' : "'not a table'"}`,
      'export { chosen as testTable }',
    ].join('\n')

  for (const mode of ['slow', 'fails'] as const) {
    it(`charges a's late error to a or the run, never to b, and the worker lives (b's boot ${mode === 'slow' ? 'is slow' : 'fails'})`, async () => {
      const p = await project({
        'a1.test.js': A1,
        'a2.test.js': "test('a2', () => {})",
        'b1.test.js': "test('b1', () => {})",
        'b2.test.js': "test('b2', () => {})",
        'table-b.mjs': tableB(mode),
      })
      const out = p.path('events.json')
      // A process of its own: the test runner's own listeners would hear what the worker's don't.
      const child = await execFileAsync(
        process.execPath,
        [...process.execArgv, fileURLToPath(fixture('boot-gap.ts')), p.dir, mode, out],
        { encoding: 'utf8' },
      ).catch((error: unknown) => error as { code?: unknown; stderr?: string })
      assert.equal('code' in child ? child.code : 0, 0, 'stderr' in child ? child.stderr : '')
      const report = JSON.parse(await readFile(out, 'utf8')) as {
        exit: unknown
        jobs: { project: string; fileId: string }[]
        events: WorkerEvent[]
      }
      assert.deepEqual(report.exit, { type: 'exit', code: 0 })
      // What a may be charged with: its own files and their tasks, or nothing (the run).
      const aFiles = new Set(
        report.jobs.filter((job) => job.project === 'a').map((job) => job.fileId),
      )
      const aOwned = new Set<string>(aFiles)
      for (const event of eventsOf(report.events, 'file-collect-end')) {
        if (aFiles.has(event.fileId)) for (const task of event.tasks) aOwned.add(task.id)
      }
      const late = (message: string) =>
        eventsOf(report.events, 'unhandled-error').filter(
          (event) => event.error.message === message,
        )
      const expected =
        mode === 'slow'
          ? ['late from a while b boots']
          : ['late from a while b boots', 'late from a after b failed']
      for (const message of expected) {
        const found = late(message)
        assert.equal(found.length, 1, message)
        const owner = found[0]?.ownerId ?? null
        assert.ok(owner === null || aOwned.has(owner), `${message}: charged to ${owner}`)
      }
      const states = eventsOf(report.events, 'test-end').map((event) => event.result.state)
      assert.deepEqual(states, mode === 'slow' ? ['pass', 'pass', 'pass'] : ['pass', 'pass'])
    })
  }
})

describe('a project whose first file a cancel dropped, at the realm tier', () => {
  it('boots from what came with that file when a later file of it comes without', async () => {
    const p = await project({
      // Holds the worker until the cancel gives it up, so b's first file waits in the queue.
      'a1.test.js': "test('a1', () => new Promise(() => {}))",
      'b1.test.js': "test('b1', () => {})",
      'b2.test.js': "test('b2', () => {})",
    })
    const a: WorkerProject = {
      identity: 'a',
      config: realmConfig(p.dir, { name: 'a' }),
      provided: {},
    }
    const b: WorkerProject = {
      identity: 'b',
      config: realmConfig(p.dir, { name: 'b' }),
      provided: {},
    }
    const events: WorkerEvent[] = []
    const transport = await transportFor('inline', {
      entry: RUNTIME_ENTRY,
      stderr: new Collect(),
    }).create({
      ...initFor('inline'),
      isolation: 'realm',
      project: a.identity,
      provided: a.provided,
      config: a.config,
    })
    const connection = connectWorker(transport, {
      methods,
      onEvents: (batch) => void events.push(...batch),
    })
    // b's first file carries b, and a watch run's cancel drops it while it waits behind a's file.
    const running = connection.run(jobOf(a, p.path('a1.test.js')))
    const dropped = connection.run(jobOf(b, p.path('b1.test.js')), b)
    connection.cancel('watch-rerun')
    await Promise.all([running, dropped])
    // Only a's test ended (given up); b's file never ran.
    assert.equal(eventsOf(events, 'test-end').length, 1)
    // The pool counts b as sent to this worker: its next file comes without it.
    await connection.run(jobOf(b, p.path('b2.test.js')))
    await transport.terminate(false)
    assert.deepEqual(await connection.exited, { type: 'exit', code: 0 })
    assert.deepEqual(
      eventsOf(events, 'unhandled-error').map((event) => event.error.code),
      [],
    )
    const ended = eventsOf(events, 'test-end').map((event) => event.result.state)
    assert.deepEqual(ended.at(-1), 'pass')
  })
})
