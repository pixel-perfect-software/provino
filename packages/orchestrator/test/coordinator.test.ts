// `runProject` end to end: real projects on disk, the fixtures' environment and globals, and real
// forked workers where it matters (a worker killed by a signal, every worker gone afterwards).
// The Jest dialect with the real node environment runs this through `provino/node` in B11's bench
// check; here the orchestrator may not depend on either, so the fixtures stand in.
import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  createResultsCache,
  defaultCacheDir,
  defaultWorkerMemoryLimit,
  ExitCode,
  exitCodeFor,
  fileIdOf,
  OrchestratorError,
  projectCacheKey,
  runProject,
  runProjects,
} from '@provino/orchestrator'
import { createReporterBus } from '@provino/reporters'
import type {
  FileInfo,
  Reporter,
  ReporterBus,
  RunInfo,
  ScheduleInput,
  TaskId,
} from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import {
  assertWorkersGone,
  Collect,
  fixture,
  PID_RECORDING_ENTRY,
  recorder,
  run,
  runtimeProject,
  type Seen,
  takeWorkerPids,
  trackedProjects,
} from './support.ts'

const makeProject = trackedProjects(afterAll)

/** The names of the events of one file, in order. */
const namesOf = (seen: readonly Seen[], fileId: TaskId): string[] =>
  seen.filter((entry) => entry.fileId === fileId).map((entry) => entry.name)

/**
 * The pairing every file keeps: a `file:start` is followed by exactly one `file:end`, and a
 * `file:end` never comes without its `file:start` (and never before it).
 */
function assertStartEndPaired(seen: readonly Seen[]): void {
  const ids = new Set(seen.flatMap((entry) => (entry.fileId === null ? [] : [entry.fileId])))
  for (const id of ids) {
    const names = namesOf(seen, id).filter((name) => name === 'file:start' || name === 'file:end')
    assert.ok(
      names.length === 0 || (names.length === 2 && names[0] === 'file:start'),
      `${id}: ${names.join(', ') || 'neither'}`,
    )
  }
}

const passing = (extra = ''): string =>
  [
    `// ${extra}`,
    "describe('suite', () => {",
    "  test('first', () => { expect(1).toBe(1) })",
    "  test('second', () => { expect(2).toBe(2) })",
    '})',
  ].join('\n')

describe('runProject over forks', () => {
  it('runs a 6-file project on at most 2 workers, with each file’s events in order', async () => {
    // The padding makes the files differ in size, so the order (largest first) is known.
    const files = Object.fromEntries(
      [1, 2, 3, 4, 5, 6].map((n) => [`f${n}.test.js`, passing('x'.repeat(n * 20))]),
    )
    const p = await makeProject(files)
    const project = runtimeProject(p.dir)
    const { summary, seen, bus, pids } = await run(project, {
      pool: { kind: 'forks', maxWorkers: 2 },
    })

    assert.equal(summary.reason, 'passed')
    assert.deepEqual(
      summary.files.map((f) => f.file.path),
      ['f6.test.js', 'f5.test.js', 'f4.test.js', 'f3.test.js', 'f2.test.js', 'f1.test.js'],
      'largest first, with no history',
    )
    assert.ok(summary.files.every((f) => f.state === 'pass' && f.errors.length === 0))
    assert.deepEqual(bus.failures(), [])
    assert.equal(exitCodeFor(summary, { policy: project.policy }), ExitCode.Pass)

    // The run is bracketed by `run:start` and `run:end`; every file is queued before any starts.
    assert.equal(seen[0]?.name, 'run:start')
    assert.equal(seen.at(-1)?.name, 'run:end')
    assert.deepEqual(
      seen[0]?.detail.files,
      summary.files.map((f) => f.file.path),
    )
    const firstStart = seen.findIndex((entry) => entry.name === 'file:start')
    const queued = seen.flatMap((entry, index) => (entry.name === 'file:queued' ? [index] : []))
    assert.equal(queued.length, 6)
    assert.ok(queued.every((index) => index < firstStart))
    assert.deepEqual(
      queued.map((index) => seen[index]?.detail.path),
      summary.files.map((f) => f.file.path),
    )

    // Per file: queued, started, collected, then task events, then ended, nothing after.
    for (const { file } of summary.files) {
      const names = namesOf(seen, file.fileId)
      assert.equal(file.fileId, fileIdOf('rt', file.path))
      assert.deepEqual(
        names.slice(0, 3),
        ['file:queued', 'file:start', 'file:collected'],
        file.path,
      )
      assert.equal(names.at(-1), 'file:end', file.path)
      const middle = names.slice(3, -1)
      assert.ok(middle.length > 0 && middle.every((name) => name.startsWith('task:')), file.path)
      const tests = seen.filter(
        (entry) =>
          entry.fileId === file.fileId && entry.name === 'task:end' && entry.detail.type === 'test',
      )
      assert.deepEqual(
        tests.map((entry) => [entry.detail.name, entry.detail.state]),
        [
          ['first', 'pass'],
          ['second', 'pass'],
        ],
      )
    }

    // At most two workers took files, numbered from 1, and each worker ran one file at a time.
    const workers = seen
      .filter((entry) => entry.name === 'file:start')
      .map((e) => e.detail.workerId)
    assert.deepEqual([...new Set(workers)].sort(), [1, 2])
    assert.equal(pids.length, 2)
  })

  // With one worker the replacement is certain; with two, the survivor may take the next files.
  for (const maxWorkers of [1, 2]) {
    it.skipIf(process.platform === 'win32')(
      `fails a file whose worker is killed by SIGSEGV with the cause, and runs every other file (${maxWorkers} worker${maxWorkers === 1 ? '' : 's'})`,
      async () => {
        const p = await makeProject({
          'a.test.js': passing('a'),
          // The largest file, so it is the first one taken.
          'boom.test.js': [
            "test('about to crash', () => {",
            "  process.kill(process.pid, 'SIGSEGV')",
            '})',
            `// ${'z'.repeat(400)}`,
          ].join('\n'),
          'c.test.js': passing('c'),
          'd.test.js': passing('d'),
          'e.test.js': passing('e'),
        })
        const project = runtimeProject(p.dir)
        const { summary, seen, pids } = await run(project, { pool: { kind: 'forks', maxWorkers } })

        const byPath = new Map(summary.files.map((f) => [f.file.path, f]))
        const boom = byPath.get('boom.test.js')
        assert.equal(boom?.state, 'fail')
        assert.deepEqual(boom?.workerExit, { type: 'signal', signal: 'SIGSEGV', likelyOom: false })
        assert.equal(boom?.errors.length, 1)
        assert.equal(boom?.errors[0]?.name, 'WorkerCrash')
        assert.equal(
          boom?.errors[0]?.message,
          'The worker running boom.test.js exited: killed by SIGSEGV',
        )
        for (const path of ['a.test.js', 'c.test.js', 'd.test.js', 'e.test.js']) {
          assert.equal(byPath.get(path)?.state, 'pass', path)
        }
        assert.equal(summary.files.length, 5)
        assert.equal(summary.reason, 'failed')
        assert.equal(
          exitCodeFor(summary, { policy: project.policy }),
          project.policy.orchestrator.exitCodes.failure,
        )

        // The crashed file ends like any other: `file:end` is its last event.
        const crashedId = boom?.file.fileId
        assert.ok(crashedId !== undefined)
        assert.equal(namesOf(seen, crashedId).at(-1), 'file:end')
        assertStartEndPaired(seen)

        // The crash cost one worker; the files after it ran on others (`run` has checked that
        // none of them, the crashed one included, is still running).
        const workers = seen
          .filter((entry) => entry.name === 'file:start')
          .map((entry) => entry.detail.workerId)
        assert.ok(pids.length >= 2 && pids.length <= 1 + 4)
        if (maxWorkers === 1) {
          assert.deepEqual(
            workers,
            [1, 2, 2, 2, 2],
            'the next file got a new worker, which was reused',
          )
          assert.equal(pids.length, 2)
        }
      },
    )
  }

  it('stops the run and kills the workers when the signal aborts: the file that had started ends as a failure, the rest are not reported', async () => {
    const p = await makeProject({
      // The biggest file runs first (no history) and never ends.
      'a-hangs.test.js': [
        "test('hangs', async () => { await new Promise(() => {}) }, 60000)",
        `// ${'h'.repeat(500)}`,
      ].join('\n'),
      'b.test.js': passing('b'),
      'c.test.js': passing('c'),
    })
    const controller = new AbortController()
    const { reporter, seen } = recorder()
    const abortOnStart: Reporter = {
      name: 'abort-on-start',
      'file:start': () => controller.abort(),
    }
    const bus = createReporterBus([reporter, abortOnStart])
    const summary = await runProject(runtimeProject(p.dir), {
      bus,
      cache: false,
      stderr: new Collect(),
      entry: PID_RECORDING_ENTRY,
      pool: { kind: 'forks', maxWorkers: 1 },
      signal: controller.signal,
    })
    const pids = await takeWorkerPids()

    assert.equal(summary.reason, 'interrupted')
    assert.equal(exitCodeFor(summary, { policy: runtimeProject(p.dir).policy }), ExitCode.Sigint)

    // The file that had started is reported: it was cut off, so it failed, and says why.
    assert.deepEqual(
      summary.files.map((f) => [f.file.path, f.state]),
      [['a-hangs.test.js', 'fail']],
    )
    const [cut] = summary.files
    assert.equal(cut?.errors.length, 1)
    assert.match(cut?.errors[0]?.message ?? '', /interrupted/i)
    assert.match(cut?.errors[0]?.message ?? '', /a-hangs\.test\.js/)
    const ends = seen.filter((entry) => entry.name === 'file:end')
    assert.deepEqual(
      ends.map((entry) => [entry.fileId, entry.detail.state]),
      [[cut?.file.fileId, 'fail']],
    )

    // The files that never started have neither `file:start` nor `file:end`, and are not in the summary.
    assert.equal(seen.filter((entry) => entry.name === 'file:start').length, 1)
    assertStartEndPaired(seen)
    for (const path of ['b.test.js', 'c.test.js']) {
      const id = fileIdOf('rt', path)
      assert.deepEqual(namesOf(seen, id), ['file:queued'], path)
    }
    // `file:end` comes before `run:end`, which closes the run.
    const names = seen.map((entry) => entry.name)
    assert.ok(names.lastIndexOf('file:end') < names.indexOf('run:end'))
    assert.equal(seen.at(-1)?.name, 'run:end')
    assert.equal(seen.at(-1)?.detail.reason, 'interrupted')
    assert.equal(pids.length, 1)
    assertWorkersGone(pids)
  })

  it('fails every file, without a hang, when no worker can start', async () => {
    const p = await makeProject(
      Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`f${n}.test.js`, passing(`${n}`)])),
    )
    const { summary, seen, stderr } = await run(runtimeProject(p.dir), {
      pool: { kind: 'forks', maxWorkers: 1, startTimeoutMs: 20_000 },
      // A worker entry that doesn't exist: each worker exits before it says ready.
      entry: new URL('./fixtures/does-not-exist.ts', import.meta.url),
    })
    assert.equal(summary.reason, 'failed')
    assert.equal(summary.files.length, 5)
    assert.ok(summary.files.every((f) => f.state === 'fail'))
    assert.ok(summary.files.every((f) => f.errors[0]?.code === 'ORCH_WORKER_EXITED'))
    assert.ok(summary.files.every((f) => f.workerExit?.type === 'exit'))
    // After the third start failure the rest fail with that error, without another attempt.
    const third = summary.files[2]?.errors[0]?.message
    assert.equal(summary.files[3]?.errors[0]?.message, third)
    assert.equal(summary.files[4]?.errors[0]?.message, third)
    assert.equal(seen.filter((entry) => entry.name === 'file:end').length, 5)
    assert.ok(stderr.text.length > 0, 'the worker’s own error reached the stderr sink')

    // A file that fails without a worker still has `file:start` before its `file:end`, with the
    // worker whose failed start it reports: its own (1, 2, 3), then the last one for the files
    // left when the pool gave up.
    assertStartEndPaired(seen)
    assert.equal(seen.filter((entry) => entry.name === 'file:start').length, 5)
    const startedOn = summary.files.map(
      (f) =>
        seen.find((entry) => entry.name === 'file:start' && entry.fileId === f.file.fileId)?.detail
          .workerId,
    )
    assert.deepEqual(startedOn, [1, 2, 3, 3, 3])
    for (const { file } of summary.files) {
      assert.deepEqual(namesOf(seen, file.fileId), ['file:queued', 'file:start', 'file:end'])
    }
  })
})

describe('runProject over inline workers', () => {
  it('replaces a worker whose file left globals behind', async () => {
    const p = await makeProject({
      'a.test.js': passing('aaa'),
      'b.test.js': passing('bb'),
      'c.test.js': passing('c'),
    })
    const leaky = await run(runtimeProject(p.dir, { environmentOptions: { leak: '__stuck' } }), {
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    const workers = leaky.seen
      .filter((entry) => entry.name === 'file:start')
      .map((entry) => entry.detail.workerId)
    assert.deepEqual(workers, [1, 2, 3], 'each file leaked, so each got a new worker')
    assert.equal(leaky.summary.reason, 'passed', 'a leak is a warning, not a failure (D22)')
    const warnings = leaky.seen.filter(
      (entry) => entry.name === 'console' && String(entry.detail.text).includes('left 1 global'),
    )
    assert.equal(warnings.length, 3, 'the worker’s warning reached the reporters')

    const clean = await run(runtimeProject(p.dir), { pool: { kind: 'inline', maxWorkers: 1 } })
    const cleanWorkers = clean.seen
      .filter((entry) => entry.name === 'file:start')
      .map((entry) => entry.detail.workerId)
    assert.deepEqual(cleanWorkers, [1, 1, 1], 'a clean worker is reused')
  })

  it('puts the file that failed last time first on the next run, through the results cache', async () => {
    const p = await makeProject({
      // Largest first with no history: big, then mid, then the failing small one.
      'big.test.js': passing('b'.repeat(300)),
      'mid.test.js': passing('m'.repeat(150)),
      'small-fails.test.js': "test('fails', () => { expect(1).toBe(2) })",
    })
    const project = runtimeProject(p.dir)
    const queuedOrder = (seen: readonly Seen[]): unknown[] =>
      seen.filter((entry) => entry.name === 'file:queued').map((entry) => entry.detail.path)

    // No `cache` option: the default directory under the project.
    const first = await run(project, {
      defaultCache: true,
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    assert.deepEqual(queuedOrder(first.seen), ['big.test.js', 'mid.test.js', 'small-fails.test.js'])
    assert.equal(first.summary.reason, 'failed')

    const history = createResultsCache(defaultCacheDir(p.dir))
    assert.equal(
      history.get(projectCacheKey(runtimeProject(p.dir)), 'small-fails.test.js')?.failed,
      true,
    )
    assert.equal(
      history.get(projectCacheKey(runtimeProject(p.dir)), 'small-fails.test.js')?.tests,
      1,
    )
    assert.equal(history.get(projectCacheKey(runtimeProject(p.dir)), 'big.test.js')?.failed, false)
    assert.equal(history.get(projectCacheKey(runtimeProject(p.dir)), 'big.test.js')?.tests, 2)

    const second = await run(project, {
      defaultCache: true,
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    const order = queuedOrder(second.seen)
    assert.equal(order[0], 'small-fails.test.js', 'the failed file runs first')
    assert.equal(order.length, 3)
  })

  it('queues the files in the order fileOrder gives, ignoring the sequencer, and refuses an order that is not a permutation', async () => {
    const p = await makeProject({
      'a.test.js': passing('a'.repeat(300)),
      'b.test.js': passing('b'),
      'c.test.js': passing('c'.repeat(100)),
    })
    const queuedOrder = (seen: readonly Seen[]): unknown[] =>
      seen.filter((entry) => entry.name === 'file:queued').map((entry) => entry.detail.path)
    const { seen } = await run(runtimeProject(p.dir), {
      cache: false,
      pool: { kind: 'inline', maxWorkers: 1 },
      fileOrder: (files) => files.toReversed(),
    })
    assert.deepEqual(queuedOrder(seen), ['c.test.js', 'b.test.js', 'a.test.js'])
    // An order of copies is still the same files: each is matched by its path.
    const copies = await run(runtimeProject(p.dir), {
      cache: false,
      pool: { kind: 'inline', maxWorkers: 1 },
      fileOrder: (files) => files.toReversed().map((file) => ({ ...file })),
    })
    assert.deepEqual(queuedOrder(copies.seen), ['c.test.js', 'b.test.js', 'a.test.js'])
    for (const bad of [
      (files: readonly ScheduleInput[]) => files.slice(1),
      (files: readonly ScheduleInput[]) => [...files.slice(1), files[1] as ScheduleInput],
    ]) {
      await assert.rejects(
        run(runtimeProject(p.dir), {
          cache: false,
          pool: { kind: 'inline', maxWorkers: 1 },
          fileOrder: bad,
        }),
        { code: 'ORCH_BAD_OPTION', message: /fileOrder/ },
      )
    }
  })

  it('runs and records nothing in the cache when it is off', async () => {
    const p = await makeProject({ 'a.test.js': passing() })
    await run(runtimeProject(p.dir), { cache: false, pool: { kind: 'inline', maxWorkers: 1 } })
    assert.equal(
      createResultsCache(defaultCacheDir(p.dir)).get(
        projectCacheKey(runtimeProject(p.dir)),
        'a.test.js',
      ),
      undefined,
    )
  })

  it('hands -t to the workers: other tests are skipped', async () => {
    const p = await makeProject({
      'a.test.js': [
        "test('alpha one', () => {})",
        "test('beta two', () => { throw new Error('should not run') })",
      ].join('\n'),
    })
    const { summary, seen } = await run(runtimeProject(p.dir), {
      testNamePattern: 'alpha',
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    const states = seen
      .filter((entry) => entry.name === 'task:end' && entry.detail.type === 'test')
      .map((entry) => [entry.detail.name, entry.detail.state])
    assert.deepEqual(states, [
      ['alpha one', 'pass'],
      ['beta two', 'skip'],
    ])
    assert.equal(summary.reason, 'passed')
  })

  it('ends a file of only todo tests as orchestrator.todoOnlyFile says, and the cache follows', async () => {
    const files = {
      'todo.test.js': "test.todo('later')",
      'all-skipped.test.js': "test.skip('a', () => {})",
    }
    const ended = (seen: readonly Seen[]): Map<string, string> =>
      new Map(
        seen
          .filter((entry) => entry.name === 'file:end')
          .map((entry) => [String(entry.path), String(entry.detail.state)]),
      )
    for (const [rule, expected] of [
      ['pass', 'pass'],
      ['skip', 'skip'],
    ] as const) {
      const p = await makeProject(files)
      const project = runtimeProject(p.dir, { policy: { orchestrator: { todoOnlyFile: rule } } })
      const { seen } = await run(project, {
        defaultCache: true,
        pool: { kind: 'inline', maxWorkers: 1 },
      })
      assert.deepEqual(
        [...ended(seen)].toSorted(),
        [
          ['all-skipped.test.js', 'skip'],
          ['todo.test.js', expected],
        ],
        `todoOnlyFile: ${rule}; a file whose every test is skipped is skipped either way`,
      )
      const cache = createResultsCache(defaultCacheDir(p.dir))
      const key = projectCacheKey(project)
      assert.equal(cache.get(key, 'todo.test.js') !== undefined, rule === 'pass', 'the cache')
      assert.equal(
        cache.get(key, 'all-skipped.test.js'),
        undefined,
        'a skipped file is not remembered',
      )
    }
  })

  it('ends a file that declares no test as orchestrator.noTestsFile says; a file whose tests are skipped, todo or left out by -t declared some', async () => {
    const files = {
      'empty.test.js': '// declares nothing\n',
      'describe-only.test.js': "describe('nothing in here', () => {})",
      'all-skipped.test.js': "test.skip('a', () => {})",
      'todo.test.js': "test.todo('later')",
      'passes.test.js': passing(),
    }
    // The rule, what `passWithNoTests` says (the run's option, else the policy's) and whether the
    // two files that declare nothing then fail.
    const cases: readonly {
      readonly rule: 'fail' | 'fail-unless-pass-with-no-tests' | 'pass'
      readonly option?: boolean
      readonly policy?: boolean
      readonly fails: boolean
    }[] = [
      { rule: 'fail', fails: true },
      { rule: 'fail', option: true, fails: true },
      { rule: 'fail-unless-pass-with-no-tests', fails: true },
      { rule: 'fail-unless-pass-with-no-tests', option: false, fails: true },
      { rule: 'fail-unless-pass-with-no-tests', option: true, fails: false },
      { rule: 'fail-unless-pass-with-no-tests', policy: true, fails: false },
      { rule: 'fail-unless-pass-with-no-tests', policy: true, option: false, fails: true },
      { rule: 'pass', fails: false },
    ]
    for (const { rule, option, policy, fails } of cases) {
      const why = `noTestsFile ${rule}, option ${option}, policy ${policy}`
      const p = await makeProject(files)
      const project = runtimeProject(p.dir, {
        policy: {
          orchestrator: {
            noTestsFile: rule,
            ...(policy === undefined ? {} : { passWithNoTests: policy }),
          },
        },
      })
      const { summary } = await run(project, {
        defaultCache: true,
        pool: { kind: 'inline', maxWorkers: 1 },
        ...(option === undefined ? {} : { passWithNoTests: option }),
      })
      const expected = fails ? 'fail' : 'pass'
      const ends = new Map(summary.files.map((result) => [result.file.path, result]))
      assert.deepEqual(
        [...ends].map(([name, result]) => [name, result.state]).toSorted(),
        [
          ['all-skipped.test.js', 'skip'],
          ['describe-only.test.js', expected],
          ['empty.test.js', expected],
          ['passes.test.js', 'pass'],
          ['todo.test.js', 'skip'],
        ],
        `${why}; a file with skipped or todo tests collected some, so it is not this`,
      )
      assert.equal(summary.reason, fails ? 'failed' : 'passed', why)
      for (const name of ['empty.test.js', 'describe-only.test.js']) {
        const result = ends.get(name)
        assert.deepEqual(
          result?.errors.map((error) => error.code),
          fails ? ['ORCH_NO_TESTS'] : [],
          `${why}: ${name}: errors`,
        )
      }
      const cache = createResultsCache(defaultCacheDir(p.dir))
      assert.equal(
        cache.get(projectCacheKey(project), 'empty.test.js')?.failed,
        fails,
        `${why}: the cache remembers the empty file as failed when it fails, as passed when it passes`,
      )
    }
  })

  it('does not fail a file for declaring no test when -t left it no test to run, and still fails the file that declares none', async () => {
    const p = await makeProject({ 'a.test.js': "test('alpha', () => {})", 'empty.test.js': '' })
    const project = runtimeProject(p.dir, { policy: { orchestrator: { noTestsFile: 'fail' } } })
    const { seen } = await run(project, {
      testNamePattern: 'nothing matches this',
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    const states = seen
      .filter((entry) => entry.name === 'file:end')
      .map((entry) => [String(entry.path), String(entry.detail.state)])
      .toSorted()
    assert.deepEqual(states, [
      ['a.test.js', 'skip'],
      ['empty.test.js', 'fail'],
    ])
  })

  it('fails a file the worker’s teardown threw for with that error, and does not call it "no tests"', async () => {
    // Jest: `runTest` rejects, so `onFailure` takes the teardown's error and `onResult`'s check of
    // the results (which finds no test) never runs, for a file that declares tests or none.
    const p = await makeProject({ 'empty.test.js': '', 'a.test.js': "test('a', () => {})" })
    const project = runtimeProject(p.dir, {
      environmentOptions: { failTeardown: true },
      policy: { orchestrator: { noTestsFile: 'fail' } },
    })
    const { summary } = await run(project, { pool: { kind: 'inline', maxWorkers: 1 } })
    const states = summary.files.map((result) => [result.file.path, result.state, result.errors])
    assert.deepEqual(states.toSorted(), [
      ['a.test.js', 'fail', []],
      ['empty.test.js', 'fail', []],
    ])
    assert.deepEqual(summary.unhandled.map((error) => error.message).toSorted(), [
      'teardown failed',
      'teardown failed',
    ])
  })

  it('fails each file a worker could not start for with the start’s own error, not a generic one', async () => {
    // The worker's runner threw in `start` (here the environment's `prepare`), so every file it is
    // handed is charged that error and has no `file-end`. The file's result carries the error, as
    // Jest's `onFailure` does for a suite that failed to run.
    const p = await makeProject({ 'a.test.js': "test('a', () => {})" })
    const project = runtimeProject(p.dir, { environmentOptions: { failPrepare: true } })
    const { summary } = await run(project, { pool: { kind: 'inline', maxWorkers: 1 } })
    const states = summary.files.map((result) => [
      result.file.path,
      result.state,
      result.errors.map((error) => error.message),
    ])
    expect(states).toEqual([['a.test.js', 'fail', ['prepare failed']]])
    // The error is the file's result, so it is not also an unhandled error of the run (a reporter
    // would print it twice, and `fail-run` count it twice).
    expect(summary.unhandled).toEqual([])
  })

  it('rejects an invalid test name pattern before anything starts', async () => {
    const p = await makeProject({ 'a.test.js': passing() })
    const { reporter, seen } = recorder()
    await assert.rejects(
      runProject(runtimeProject(p.dir), {
        bus: createReporterBus([reporter]),
        cache: false,
        entry: PID_RECORDING_ENTRY,
        stderr: new Collect(),
        testNamePattern: '(unclosed',
        pool: { kind: 'forks', maxWorkers: 2 },
      }),
      { code: 'ORCH_BAD_PATTERN', message: /\(unclosed/ },
    )
    assert.deepEqual(seen, [], 'not even run:start')
    assert.deepEqual(await takeWorkerPids(), [], 'no worker was spawned')
  })

  it('reports nothing for any file when the signal is already aborted: no file:start, no file:end, an interrupted run', async () => {
    const p = await makeProject({ 'a.test.js': passing('a'), 'b.test.js': passing('b') })
    const { summary, seen } = await run(runtimeProject(p.dir), {
      pool: { kind: 'inline', maxWorkers: 1 },
      signal: AbortSignal.abort(),
    })
    assert.equal(summary.reason, 'interrupted')
    assert.deepEqual(summary.files, [])
    assert.deepEqual(
      seen.map((entry) => entry.name),
      ['run:start', 'file:queued', 'file:queued', 'run:end'],
    )
  })

  it('rejects a bad recycle, deadline or bail option before run:start: reporters never see a run that cannot happen', async () => {
    const p = await makeProject({ 'a.test.js': passing() })
    const bad: readonly Partial<Parameters<typeof runProject>[1]>[] = [
      { pool: { kind: 'inline', recycle: { maxFilesPerWorker: 0 } } },
      { pool: { kind: 'inline', recycle: { memoryLimitBytes: -1 } } },
      { pool: { kind: 'inline', fileTimeoutMs: 0 } },
      { bail: { count: 0 } },
      { bail: { count: 1.5 } },
    ]
    for (const extra of bad) {
      const { reporter, seen } = recorder()
      await assert.rejects(
        runProject(runtimeProject(p.dir), {
          bus: createReporterBus([reporter]),
          cache: false,
          stderr: new Collect(),
          pool: { kind: 'inline' },
          ...extra,
        }),
        { code: 'ORCH_BAD_OPTION' },
      )
      assert.deepEqual(seen, [], 'not even run:start')
    }
  })

  it('refuses detectLeaks under isolation none, naming it, before run:start (B23d A4, D114)', async () => {
    const p = await makeProject({ 'a.test.js': passing() })
    const { reporter, seen } = recorder()
    await assert.rejects(
      runProject(
        { ...runtimeProject(p.dir), isolation: 'none' },
        {
          bus: createReporterBus([reporter]),
          cache: false,
          stderr: new Collect(),
          pool: { kind: 'inline' },
          detectLeaks: (project) => project.isolation === 'none',
        },
      ),
      (error: unknown) =>
        error instanceof OrchestratorError &&
        error.code === 'ORCH_BAD_OPTION' &&
        error.message.includes('`none`'),
    )
    assert.deepEqual(seen, [], 'not even run:start')
  })

  it('closes the pool, tells the bus and ends the run with run:end when something throws after run:start', async () => {
    const p = await makeProject({
      'a.test.js': passing('a'),
      'b.test.js': passing('b'),
      'c.test.js': passing('c'),
    })
    const { reporter, seen } = recorder()
    const inner = createReporterBus([reporter])
    // A bus that breaks once the first file has run: `file:end` rejects.
    const broken: ReporterBus = {
      add: (added) => inner.add(added),
      emit: (event, ...args) =>
        event === 'file:end'
          ? Promise.reject(new Error('the bus broke'))
          : inner.emit(event, ...args),
    }
    await assert.rejects(
      runProject(runtimeProject(p.dir), {
        bus: broken,
        cache: false,
        stderr: new Collect(),
        entry: PID_RECORDING_ENTRY,
        pool: { kind: 'forks', maxWorkers: 2 },
      }),
      { message: 'the bus broke' },
    )
    const pids = await takeWorkerPids()
    assert.ok(pids.length > 0)
    assertWorkersGone(pids)

    // `run:start` was emitted, so the run is closed: the error, then `run:end` as failed.
    assert.equal(seen[0]?.name, 'run:start')
    assert.deepEqual(
      seen.slice(-2).map((entry) => [entry.name, entry.detail.message ?? entry.detail.reason]),
      [
        ['error', 'the bus broke'],
        ['run:end', 'failed'],
      ],
    )
    assert.equal(seen.at(-2)?.detail.origin, 'coordinator')
  })

  it('finds no files: run:start and run:end only, and the no-tests exit code', async () => {
    const p = await makeProject({ 'readme.md': 'no tests here' })
    const project = runtimeProject(p.dir)
    const { summary, seen, pids } = await run(project, { pool: { kind: 'forks' } })
    assert.deepEqual(
      seen.map((entry) => entry.name),
      ['run:start', 'run:end'],
    )
    assert.deepEqual(summary.files, [])
    assert.equal(summary.reason, 'passed')
    assert.deepEqual(pids, [])
    assert.equal(
      exitCodeFor(summary, { policy: project.policy }),
      project.policy.orchestrator.exitCodes.noTests,
    )
    assert.equal(exitCodeFor(summary, { policy: project.policy, passWithNoTests: true }), 0)
  })

  it('fails the file, not the run, for a collection error, and reports its errors', async () => {
    const p = await makeProject({
      'bad.test.js': "throw new Error('cannot collect')",
      'good.test.js': passing(),
    })
    const { summary } = await run(runtimeProject(p.dir), {
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    const byPath = new Map(summary.files.map((f) => [f.file.path, f]))
    assert.equal(byPath.get('good.test.js')?.state, 'pass')
    assert.equal(byPath.get('bad.test.js')?.state, 'fail')
    assert.match(byPath.get('bad.test.js')?.errors[0]?.message ?? '', /cannot collect/)
    assert.equal(summary.reason, 'failed')
  })

  it('drops the history of a file that is no longer discovered, and keeps the files that are', async () => {
    const p = await makeProject({ 'a.test.js': passing('a'), 'b.test.js': passing('b') })
    const dir = join(p.dir, 'cache')
    const inline = { kind: 'inline', maxWorkers: 1 } as const
    await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool: inline })
    const first = createResultsCache(dir)
    assert.notEqual(first.get(projectCacheKey(runtimeProject(p.dir)), 'a.test.js'), undefined)
    assert.notEqual(first.get(projectCacheKey(runtimeProject(p.dir)), 'b.test.js'), undefined)

    await rm(p.path('b.test.js'))
    await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool: inline })
    const second = createResultsCache(dir)
    assert.notEqual(second.get(projectCacheKey(runtimeProject(p.dir)), 'a.test.js'), undefined)
    assert.equal(
      second.get(projectCacheKey(runtimeProject(p.dir)), 'b.test.js'),
      undefined,
      'a deleted file has no history',
    )
  })

  it('keeps what another run wrote to the cache while this one was running', async () => {
    const p = await makeProject({ 'a.test.js': passing('a') })
    const dir = join(p.dir, 'cache')
    const inline = { kind: 'inline', maxWorkers: 1 } as const
    // This run's cache is opened first; then another project’s run writes the file.
    const early = createResultsCache(dir)
    await run(runtimeProject(p.dir, { name: 'other' }), {
      cache: createResultsCache(dir),
      pool: inline,
    })
    await run(runtimeProject(p.dir), { cache: early, pool: inline })
    const merged = createResultsCache(dir)
    assert.notEqual(
      merged.get(projectCacheKey(runtimeProject(p.dir, { name: 'other' })), 'a.test.js'),
      undefined,
      'the other run’s history survives',
    )
    assert.notEqual(merged.get(projectCacheKey(runtimeProject(p.dir)), 'a.test.js'), undefined)
  })

  it('records the run in the cache it is given, replacing the old history', async () => {
    const p = await makeProject({ 'a.test.js': passing() })
    const cache = createResultsCache(join(p.dir, 'cache'))
    cache.record(projectCacheKey(runtimeProject(p.dir)), 'a.test.js', {
      durationMs: 12,
      failed: false,
      tests: 2,
      at: 0,
    })
    const { summary } = await run(runtimeProject(p.dir), {
      cache,
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    assert.equal(summary.reason, 'passed')
    await cache.write()
    // The file ran, so the cache holds this run's duration and test count.
    const history = createResultsCache(join(p.dir, 'cache')).get(
      projectCacheKey(runtimeProject(p.dir)),
      'a.test.js',
    )
    assert.notEqual(history?.durationMs, 12)
    assert.equal(history?.tests, 2)
    assert.equal(history?.failed, false)
  })
})

describe('worker sizing (D301)', () => {
  type KeyCosts = { readonly ready: number[]; readonly cold: number[] }

  /** The start costs `results.json` in `dir` holds, by worker key id. */
  async function startCostsIn(dir: string): Promise<Record<string, KeyCosts>> {
    const text = await readFile(join(dir, 'results.json'), 'utf8').catch(() => '{}')
    return (
      (JSON.parse(text) as { startCosts?: { keys?: Record<string, KeyCosts> } }).startCosts?.keys ??
      {}
    )
  }

  /** Each file's warm time in `results.json` in `dir`, by path (`undefined`: none). */
  async function warmTimesIn(dir: string): Promise<Map<string, number | undefined>> {
    const text = await readFile(join(dir, 'results.json'), 'utf8')
    const { projects } = JSON.parse(text) as {
      projects: Record<string, Record<string, { warmMs?: number }>>
    }
    const warm = new Map<string, number | undefined>()
    for (const files of Object.values(projects)) {
      for (const [path, history] of Object.entries(files)) warm.set(path, history.warmMs)
    }
    return warm
  }

  /** How many of `warm`'s files have a warm time. */
  const withWarm = (warm: ReadonlyMap<string, number | undefined>): number =>
    [...warm.values()].filter((ms) => ms !== undefined).length

  /**
   * Records a spawn to ready of `ms` and a cold start of 0 five times (the whole window) for every
   * worker key the cache in `dir` knows: a cost so high that a plan from the cache's history is one
   * worker, with the cold start learned, so no worker is added while one is learned.
   */
  async function seedStartCost(
    dir: string,
    ms: number,
    coldMs: number | undefined = 0,
  ): Promise<void> {
    const ids = Object.keys(await startCostsIn(dir))
    assert.ok(ids.length > 0, 'the run recorded a start cost')
    const cache = createResultsCache(dir)
    for (const id of ids)
      for (let n = 0; n < 5; n++)
        cache.recordStartCost(id, coldMs === undefined ? { readyMs: ms } : { readyMs: ms, coldMs })
    await cache.write()
  }

  const tenFiles = (body: (n: number) => string): Record<string, string> =>
    Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`f${n + 1}.test.js`, body(n)]))
  const pool = { kind: 'forks', maxWorkers: 4 } as const

  it('records each forked worker’s start cost in the results cache, and the next run plans fewer workers from it', async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    const first = await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    assert.equal(first.summary.reason, 'passed')
    const costs = Object.values(await startCostsIn(dir))
    assert.equal(costs.length, 1, 'one worker key')
    assert.equal(costs[0]?.ready.length, first.pids.length, 'one sample per worker started')
    assert.ok(costs[0]?.ready.every((ms) => ms > 0))

    const second = await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    assert.equal(second.summary.reason, 'passed')
    assert.equal(second.summary.files.length, 10)
    assert.ok(second.pids.length < 4, `${second.pids.length} workers for ten tiny files`)
  })

  it('starts exactly the planned one worker, where the history-free run started the whole cap', async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    const cold = await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    assert.equal(
      cold.pids.length,
      4,
      'the history-free run starts the cap: ten files, four workers',
    )
    // Ten tiny files and a start of ten seconds: one worker is the plan.
    await seedStartCost(dir, 10_000)
    const planned = await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    assert.equal(planned.summary.reason, 'passed')
    assert.equal(planned.pids.length, 1)
  })

  it('plans from a whole run’s history only: after a -t run the next run ramps, and the one after plans', async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    const partial = await run(runtimeProject(p.dir), {
      cache: createResultsCache(dir),
      pool,
      testNamePattern: 'first',
    })
    assert.equal(partial.summary.reason, 'passed')
    // A plan from what the -t run recorded would be one worker.
    await seedStartCost(dir, 10_000)
    const whole = await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    assert.equal(whole.summary.reason, 'passed')
    assert.equal(whole.pids.length, 4, 'no plan from the -t run: the cap starts at once')
    await seedStartCost(dir, 10_000)
    const next = await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    assert.equal(next.pids.length, 1, 'the whole run’s history plans')
  })

  it('plans nothing from files that failed: the next run ramps', async () => {
    const failing = (n: number): string => `// ${n}\ntest('fails', () => { expect(1).toBe(2) })`
    const p = await makeProject(tenFiles(failing))
    const dir = join(p.dir, 'cache')
    await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    await seedStartCost(dir, 10_000)
    const next = await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    assert.equal(next.summary.reason, 'failed')
    assert.equal(next.pids.length, 4, 'no plan from failed files: the cap starts at once')
  })

  it('keeps the start costs of a run of several projects in the first project’s cache', async () => {
    const a = await makeProject({ 'a1.test.js': passing('a1'), 'a2.test.js': passing('a2') })
    const b = await makeProject({ 'b1.test.js': passing('b1'), 'b2.test.js': passing('b2') })
    const { reporter } = recorder()
    const summary = await runProjects(
      [runtimeProject(a.dir, { name: 'a' }), runtimeProject(b.dir, { name: 'b' })],
      {
        bus: createReporterBus([reporter]),
        stderr: new Collect(),
        pool,
        entry: PID_RECORDING_ENTRY,
      },
    )
    assertWorkersGone(await takeWorkerPids())
    assert.equal(summary.reason, 'passed')
    // Below `realm` each project's workers have a key of their own: both keys, one place.
    assert.equal(Object.keys(await startCostsIn(defaultCacheDir(a.dir))).length, 2)
    assert.deepEqual(await startCostsIn(defaultCacheDir(b.dir)), {})
  })

  it("writes a warm time for every file but each worker's first, and keeps an earlier one for a first file", async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    const twoForks = { kind: 'forks', maxWorkers: 2 } as const
    const first = await run(runtimeProject(p.dir), {
      cache: createResultsCache(dir),
      pool: twoForks,
    })
    assert.equal(first.summary.reason, 'passed')
    const warm = await warmTimesIn(dir)
    assert.equal(warm.size, 10)
    assert.equal(withWarm(warm), 10 - first.pids.length, 'every file but each worker’s first')
    const second = await run(runtimeProject(p.dir), {
      cache: createResultsCache(dir),
      pool: twoForks,
    })
    assert.equal(second.summary.reason, 'passed')
    const next = await warmTimesIn(dir)
    for (const [path, ms] of warm) {
      if (ms !== undefined) assert.notEqual(next.get(path), undefined, `${path} kept a warm time`)
    }
  })

  it('the next run pairs a first file with its warm time and records a cold sample', async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    const learned = Object.values(await startCostsIn(dir))
    assert.deepEqual(
      learned.map((costs) => costs.cold),
      [[]],
      'no file had a warm time to pair with',
    )
    // No cold start learned yet: the file with the longest warm time runs first, as a worker's first.
    const second = await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    assert.equal(second.summary.reason, 'passed')
    const costs = Object.values(await startCostsIn(dir))
    assert.equal(costs.length, 1)
    assert.ok((costs[0]?.cold.length ?? 0) >= 1, 'a cold start sample')
    assert.ok(costs[0]?.cold.every((ms) => ms >= 0))
  })

  it('an inline run records no sample and writes no warm time', async () => {
    const p = await makeProject({ 'a.test.js': passing('a'), 'b.test.js': passing('b') })
    const dir = join(p.dir, 'cache')
    await run(runtimeProject(p.dir), {
      cache: createResultsCache(dir),
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    assert.deepEqual(await startCostsIn(dir), {})
    // An in-process time is no worker's warm time: a later forked run would pair against it.
    assert.equal(withWarm(await warmTimesIn(dir)), 0)
  })

  it('a -t run records no cold sample and no warm time', async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool })
    const warm = await warmTimesIn(dir)
    const partial = await run(runtimeProject(p.dir), {
      cache: createResultsCache(dir),
      pool,
      testNamePattern: 'first',
    })
    assert.equal(partial.summary.reason, 'passed')
    assert.deepEqual(await warmTimesIn(dir), warm, 'the warm times are the whole run’s')
    for (const costs of Object.values(await startCostsIn(dir))) assert.deepEqual(costs.cold, [])
  })

  it('keeps the plan and the order of a run with a custom file order: no cold start hint, no learning worker', async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    const given: ScheduleInput[] = []
    const fileOrder = (files: readonly ScheduleInput[]): ScheduleInput[] => {
      given.push(...files)
      return [...files]
    }
    await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool, fileOrder })
    // A start of ten seconds and no cold start learned: a plan of one, and one more while learning.
    await seedStartCost(dir, 10_000, undefined)
    given.length = 0
    const next = await run(runtimeProject(p.dir), {
      cache: createResultsCache(dir),
      pool,
      fileOrder,
    })
    assert.equal(next.summary.reason, 'passed')
    assert.equal(given.length, 10)
    assert.ok(
      given.every((input) => !('coldStartMs' in input)),
      'the custom order is handed no cold start hint',
    )
    assert.equal(next.pids.length, 1, 'nothing is promoted, so no worker is added to learn')
  })

  it('writes no warm time and pairs no cold start under coverage', async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    const twoForks = { kind: 'forks', maxWorkers: 2 } as const
    await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool: twoForks })
    const warm = await warmTimesIn(dir)
    assert.ok(withWarm(warm) > 0)
    const plain = runtimeProject(p.dir)
    const covered = {
      ...plain,
      config: {
        ...plain.config,
        coverage: {
          provider: 'istanbul' as const,
          globalRoot: p.dir,
          projectRoot: p.dir,
          include: [],
          includeRoot: true,
          force: [],
          testFiles: ['**/*.test.js'],
          testRegex: [],
          testIgnorePatterns: [],
          excludePatterns: ['/node_modules/'],
          excludePaths: [],
        },
      },
    }
    const second = await run(covered, { cache: createResultsCache(dir), pool: twoForks })
    assert.equal(second.summary.reason, 'passed')
    assert.deepEqual(await warmTimesIn(dir), warm, 'an instrumented time is no warm time')
    for (const costs of Object.values(await startCostsIn(dir))) assert.deepEqual(costs.cold, [])
  })

  it('writes no warm time and pairs no cold start for a file that skipped a test', async () => {
    const p = await makeProject(tenFiles((n) => passing(String(n))))
    const dir = join(p.dir, 'cache')
    const twoForks = { kind: 'forks', maxWorkers: 2 } as const
    await run(runtimeProject(p.dir), { cache: createResultsCache(dir), pool: twoForks })
    const warm = await warmTimesIn(dir)
    assert.ok(withWarm(warm) > 0)
    for (let n = 0; n < 10; n++) {
      await writeFile(
        join(p.dir, `f${n + 1}.test.js`),
        [
          `// ${n}`,
          "test('runs', () => { expect(1).toBe(1) })",
          "test.skip('skipped', () => { expect(1).toBe(1) })",
        ].join('\n'),
      )
    }
    const second = await run(runtimeProject(p.dir), {
      cache: createResultsCache(dir),
      pool: twoForks,
    })
    assert.equal(second.summary.reason, 'passed')
    assert.deepEqual(await warmTimesIn(dir), warm, 'a file cut short by a skip has no whole time')
    for (const costs of Object.values(await startCostsIn(dir))) assert.deepEqual(costs.cold, [])
  })

  it('records nothing for an inline pool', async () => {
    const p = await makeProject({ 'a.test.js': passing('a'), 'b.test.js': passing('b') })
    const dir = join(p.dir, 'cache')
    await run(runtimeProject(p.dir), {
      cache: createResultsCache(dir),
      pool: { kind: 'inline', maxWorkers: 1 },
    })
    assert.deepEqual(await startCostsIn(dir), {})
  })
})

describe('runProject over an inline worker that holds more memory than the limit', () => {
  it('keeps the worker: its memory is the coordinator’s own, and a replacement would free none of it', async () => {
    // What a CI runner does by default: a limit under the heap the test process already holds.
    const p = await makeProject({
      'a.test.js': passing('a'),
      'b.test.js': passing('b'),
      'c.test.js': passing('c'),
    })
    const { summary, seen } = await run(runtimeProject(p.dir), {
      pool: { kind: 'inline', maxWorkers: 1, recycle: { memoryLimitBytes: 1 } },
    })
    assert.deepEqual(
      summary.files.map((file) => file.state),
      ['pass', 'pass', 'pass'],
    )
    const workers = seen
      .filter((entry) => entry.name === 'file:start')
      .map((entry) => entry.detail.workerId)
    assert.deepEqual(workers, [1, 1, 1], 'one inline worker took every file')
  })
})

describe('runProject over real threads under the default memory limit', () => {
  it('reuses a healthy worker for every file: a thread is measured by its own heap, not by the process-wide `external`', async () => {
    // A thread's `process.memoryUsage().external` counts ArrayBuffers the whole run reserves (oxc's
    // raw transfer buffer alone is about 6 GiB), so `heapUsed + external` put every thread over
    // the default limit, and every file got a fresh thread. jest-worker reads `heapUsed`.
    const p = await makeProject({
      'a.test.js': passing('a'),
      'b.test.js': passing('b'),
      'c.test.js': passing('c'),
      'd.test.js': passing('d'),
    })
    // The default is a quarter of the memory over the workers, never under 512 MiB. A container
    // with 1 GiB to give is that floor however many workers there are, on any machine.
    const project = runtimeProject(p.dir)
    const original = process.constrainedMemory
    process.constrainedMemory = () => 1024 * 1024 * 1024
    let result: Awaited<ReturnType<typeof run>>
    try {
      assert.equal(defaultWorkerMemoryLimit(1), 512 * 1024 * 1024, 'the default is the floor')
      result = await run(project, { pool: { kind: 'threads', maxWorkers: 1 } })
    } finally {
      process.constrainedMemory = original
    }
    const { summary, seen } = result
    assert.deepEqual(
      summary.files.map((file) => file.state),
      ['pass', 'pass', 'pass', 'pass'],
    )
    const workers = seen
      .filter((entry) => entry.name === 'file:start')
      .map((entry) => entry.detail.workerId)
    assert.equal(workers.length, 4)
    assert.equal(new Set(workers).size, 1, `one thread took every file, got ${workers.join(', ')}`)
  })
})

describe('runProject over real threads under a memory limit', () => {
  it('keeps a thread that only makes garbage: it collects once before it reports its heap', async () => {
    // Each file allocates 160 MB nothing refers to once its test returns: the limit is under that
    // and over what a thread lives on, so only the collection keeps the worker.
    const garbage = (name: string): string =>
      [
        `// ${name}`,
        "test('makes garbage', () => {",
        '  const scratch = new Array(20_000_000).fill(0)',
        '  expect(scratch.length).toBe(20_000_000)',
        '})',
        '',
      ].join('\n')
    const p = await makeProject(
      Object.fromEntries(['a', 'b', 'c'].map((n) => [`${n}.test.js`, garbage(n)])),
    )
    const { summary, seen } = await run(runtimeProject(p.dir), {
      pool: { kind: 'threads', maxWorkers: 1, recycle: { memoryLimitBytes: 128 * 1024 * 1024 } },
    })
    assert.ok(
      summary.files.every((file) => file.state === 'pass'),
      'every file passed',
    )
    const workers = seen
      .filter((entry) => entry.name === 'file:start')
      .map((entry) => entry.detail.workerId)
    assert.equal(workers.length, 3)
    assert.equal(new Set(workers).size, 1, `one thread took every file, got ${workers.join(', ')}`)
  })
})

describe('runProject: pool and run lifecycle', () => {
  it('runs an inline pool on one worker whatever maxWorkers says: three passing files all pass', async () => {
    const p = await makeProject({
      'a.test.js': passing('a'),
      'b.test.js': passing('b'),
      'c.test.js': passing('c'),
    })
    const { summary, seen } = await run(runtimeProject(p.dir), {
      pool: { kind: 'inline', maxWorkers: 4 },
    })
    assert.deepEqual(
      summary.files.map((file) => file.state),
      ['pass', 'pass', 'pass'],
    )
    assert.equal(summary.reason, 'passed')
    assert.deepEqual(summary.unhandled, [])
    const workers = seen
      .filter((entry) => entry.name === 'file:start')
      .map((e) => e.detail.workerId)
    assert.equal(new Set(workers).size, 1, 'one inline worker took every file')
  })

  it('keeps the history of two unnamed projects in one root, run in turn', async () => {
    const p = await makeProject({ 'a1.test.js': passing('a'), 'b1.test.js': passing('b') })
    const dir = join(p.dir, 'cache')
    const inline = { kind: 'inline', maxWorkers: 1 } as const
    const onlyA = runtimeProject(p.dir, { name: '', include: ['a*.test.js'] })
    const onlyB = runtimeProject(p.dir, { name: '', include: ['b*.test.js'] })
    for (const project of [onlyA, onlyB, onlyA, onlyB]) {
      await run(project, { cache: createResultsCache(dir), pool: inline })
    }
    const cache = createResultsCache(dir)
    assert.notEqual(cache.get(projectCacheKey(onlyA), 'a1.test.js'), undefined)
    assert.notEqual(cache.get(projectCacheKey(onlyB), 'b1.test.js'), undefined)
    assert.notEqual(projectCacheKey(onlyA), projectCacheKey(onlyB))
  })

  it('sends a fork’s direct stdout writes to the stdout sink, not the process’s', async () => {
    const p = await makeProject({
      'raw.test.js': [
        "import { writeSync } from 'node:fs'",
        "test('writes to fd 1', () => { writeSync(1, 'RAW\\n') })",
      ].join('\n'),
    })
    const stdout = new Collect()
    const { summary } = await run(runtimeProject(p.dir), {
      pool: { kind: 'forks', maxWorkers: 1 },
      stdout,
    })
    assert.equal(summary.reason, 'passed')
    assert.match(stdout.text, /RAW/)
  })

  it('ends promptly when the signal aborts while a worker is still starting', async () => {
    const p = await makeProject({ 'a.test.js': passing() })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 200)
    const started = performance.now()
    const stderr = new Collect()
    const summary = await runProject(runtimeProject(p.dir), {
      bus: createReporterBus([]),
      cache: false,
      stderr,
      entry: fixture('silent-worker.ts').href,
      pool: { kind: 'forks', maxWorkers: 1, startTimeoutMs: 8000 },
      signal: controller.signal,
    })
    assert.equal(summary.reason, 'interrupted')
    assert.ok(performance.now() - started < 4000, 'did not wait for the start timeout')
  })

  it('shows what a worker sends when it stops after its last file’s file:end, though it stops while other files run', async () => {
    // Under `none` the environment's leak report comes at stop, as a console warning. Workers are
    // stopped as soon as no file is left to wait for, which can be before that file's `file:end`.
    const p = await makeProject({ 'a.test.js': passing('aaaa'), 'b.test.js': passing() })
    const project = {
      ...runtimeProject(p.dir, { environmentOptions: { leak: '__stuck' } }),
      isolation: 'none' as const,
    }
    const { summary, seen } = await run(project, { pool: { kind: 'forks', maxWorkers: 2 } })
    assert.equal(summary.reason, 'passed')
    const warnings = seen.flatMap((entry, index) =>
      entry.name === 'console' && String(entry.detail.text).includes('when the worker stopped')
        ? [{ index, fileId: entry.fileId }]
        : [],
    )
    assert.equal(warnings.length, 2, 'one warning per worker')
    for (const { index, fileId } of warnings) {
      const ended = seen.findIndex((entry) => entry.name === 'file:end' && entry.fileId === fileId)
      assert.ok(ended >= 0 && ended < index, 'under the file it ran last, after its file:end')
    }
  })

  it.skipIf(process.platform === 'win32')(
    'reports a worker that crashes when told to stop, and does not pass the run',
    async () => {
      const p = await makeProject({ 'a.test.js': passing() })
      const { summary, seen } = await run(runtimeProject(p.dir), {
        pool: { kind: 'forks', maxWorkers: 1 },
        entry: fixture('crash-on-stop-main.ts'),
      })
      const errors = seen.filter((entry) => entry.name === 'error')
      assert.equal(errors.length, 1)
      assert.match(String(errors[0]?.detail.message), /exited while it ran no file/)
      assert.equal(errors[0]?.detail.origin, 'coordinator')
      assert.equal(summary.unhandled.length, 1)
      assert.equal(summary.reason, 'failed')
    },
  )
})

describe('run:start: expected times and the worker cap (B26)', () => {
  /** What `run:start` carried: the run's info and each file by path. */
  function announce(): {
    readonly reporter: Reporter
    readonly info: () => RunInfo | undefined
    readonly files: () => ReadonlyMap<string, FileInfo>
  } {
    let info: RunInfo | undefined
    const files = new Map<string, FileInfo>()
    return {
      reporter: {
        name: 'announce',
        'run:start': (started, announced) => {
          info = started
          files.clear()
          for (const file of announced) files.set(file.path, file)
        },
      },
      info: () => info,
      files: () => files,
    }
  }

  it('a file with history carries its last run’s time', async () => {
    const p = await makeProject({ 'a.test.js': passing(), 'b.test.js': passing() })
    const project = runtimeProject(p.dir)
    const cache = createResultsCache(`${p.dir}/.cache`)
    await run(project, { pool: { kind: 'inline' }, cache })
    await cache.write()
    const seen = announce()
    await runProject(project, {
      bus: createReporterBus([seen.reporter]),
      stderr: new Collect(),
      cache: createResultsCache(`${p.dir}/.cache`),
      pool: { kind: 'inline' },
    })
    for (const name of ['a.test.js', 'b.test.js']) {
      assert.equal(typeof seen.files().get(name)?.expectedMs, 'number', name)
    }
  })

  it('without history, a shard reads the timings file: a time there is carried, a file with none has no key', async () => {
    const p = await makeProject({ 'a.test.js': passing(), 'b.test.js': passing() })
    await writeFile(
      join(p.dir, 'provino.timings.json'),
      JSON.stringify({ version: 1, files: { 'a.test.js': 321 } }),
    )
    const seen = announce()
    await runProject(runtimeProject(p.dir), {
      bus: createReporterBus([seen.reporter]),
      stderr: new Collect(),
      cache: false,
      pool: { kind: 'inline' },
      shard: { index: 1, count: 1 },
    })
    assert.equal(seen.files().get('a.test.js')?.expectedMs, 321)
    assert.ok(seen.files().has('b.test.js'))
    assert.equal('expectedMs' in (seen.files().get('b.test.js') ?? {}), false)
  })

  it('with no history and no timings no file has the key, and workers is the pool’s cap', async () => {
    const p = await makeProject({ 'a.test.js': passing() })
    const seen = announce()
    await runProject(runtimeProject(p.dir), {
      bus: createReporterBus([seen.reporter]),
      stderr: new Collect(),
      cache: false,
      pool: { kind: 'forks', maxWorkers: 3 },
    })
    assert.equal('expectedMs' in (seen.files().get('a.test.js') ?? {}), false)
    assert.equal(seen.info()?.workers, 3)
    const inline = announce()
    await runProject(runtimeProject(p.dir), {
      bus: createReporterBus([inline.reporter]),
      stderr: new Collect(),
      cache: false,
      pool: { kind: 'inline', maxWorkers: 3 },
    })
    assert.equal(inline.info()?.workers, 1, 'an inline pool runs one file at a time')
  })
})
