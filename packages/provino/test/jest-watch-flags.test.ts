// `provino jest --watchAll` with `--coverage`, `--collectTests` and `--detectOpenHandles` (a
// session on a pipe, in this process, a saved file starting the second run): Jest 30.5.2 refuses
// none of them under watch (jest-core's `watch.ts` and `runJest.ts` read them on every run), so
// each run collects or lists as the same run without `--watch` does; the open handles are
// collected in band and never printed under watch. The `watch/*`
// goldens of the same flags (`coverage-all`, `coverage-changed`, `collect-tests`,
// `detect-open-handles`) are `jest-watch.test.ts`'s.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, it } from 'provino'
import { commitAll, initRepo } from './hermetic-git.ts'
import { jestConfigJson, makeProject, passing } from './support.ts'
import { FakeStdin, FakeTerminal, runJestCommand, SESSION_MS, skipped } from './watch-goldens.ts'

const projects: { cleanup(): Promise<void> }[] = []
afterAll(async () => {
  await Promise.all(projects.map((project) => project.cleanup()))
})

interface Sink {
  readonly event: (event: { kind: 'change'; path: string; mtimeMs: undefined }) => void
}

/** Starts the session and gives back what a test needs to run it twice and end it. */
async function watching(
  args: readonly string[],
  files: Readonly<Record<string, string>>,
  jest = {},
  options: {
    /** What to do to the project before the session starts (a repository for `--watch`). */
    readonly setup?: (project: Awaited<ReturnType<typeof makeProject>>) => Promise<void>
    /** The session's own file watcher in place of the changes this file feeds it. */
    readonly realWatcher?: boolean
  } = {},
) {
  const project = await makeProject({
    'jest.config.json': jestConfigJson(undefined, jest),
    ...files,
  })
  projects.push(project)
  await options.setup?.(project)
  const terminal = new FakeTerminal(false)
  const controller = new AbortController()
  let sink: Sink | undefined
  const result = runJestCommand(['--config', project.path('jest.config.json'), ...args], {
    stdout: terminal,
    stderr: terminal,
    cwd: project.dir,
    env: { TERM: 'xterm-256color', NO_COLOR: '1' },
    stdin: new FakeStdin(),
    signal: controller.signal,
    ...(options.realWatcher === true
      ? {}
      : {
          watchChanges: (given: Sink) => {
            sink = given
            return { close: () => undefined }
          },
        }),
  })
  return {
    project,
    terminal,
    /** Saves `name` (new text) and says so to the session (the watcher sees it for itself). */
    async save(name: string, text: string): Promise<void> {
      await writeFile(project.path(name), text)
      if (options.realWatcher === true) return
      assert.ok(sink, 'the session has not started')
      sink.event({ kind: 'change', path: project.path(name), mtimeMs: undefined })
    },
    async end(): Promise<number> {
      controller.abort()
      return await result
    },
  }
}

/** `terminal.waitFor` with a deadline that shows the output, so a missing line is a failure, not a hang. */
async function until(terminal: FakeTerminal, pattern: RegExp, count: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no ${pattern} x${count}. Output:\n${terminal.text}`)),
      SESSION_MS,
    )
  })
  try {
    await Promise.race([terminal.waitFor(pattern, count), late])
  } finally {
    clearTimeout(timer)
  }
}

const SOURCE = 'module.exports = { add: (a, b) => a + b, unused: () => 0 }\n'
const TEST =
  "const { add } = require('../src/a.js')\ntest('adds', () => { expect(add(1, 2)).toBe(3) })\n"
const timeout = { timeout: SESSION_MS + 30_000 }

describe('provino jest --watchAll --coverage', () => {
  it('collects and reports coverage on every run', timeout, async () => {
    const watch = await watching(
      ['--watchAll', '--coverage'],
      { 'src/a.js': SOURCE, 'tests/a.test.js': TEST },
      { collectCoverageFrom: ['src/**/*.js'], coverageReporters: ['text'] },
    )
    await until(watch.terminal, /^All files/gm, 1)
    await watch.save('src/a.js', SOURCE.replace('unused: () => 0', 'unused: () => 1'))
    await until(watch.terminal, /^All files/gm, 2)
    assert.equal(await watch.end(), 0)
    // The table is each run's own: the saved file's table follows the second run's summary.
    assert.equal(watch.terminal.text.match(/^Tests:/gm)?.length, 2)
    assert.doesNotMatch(watch.terminal.text, /not supported/)
  })

  it('collects V8 coverage afresh on every run', timeout, async () => {
    const watch = await watching(
      ['--watchAll', '--coverage'],
      { 'src/a.js': SOURCE, 'tests/a.test.js': TEST },
      { collectCoverageFrom: ['src/**/*.js'], coverageReporters: ['text'], coverageProvider: 'v8' },
    )
    await until(watch.terminal, /^All files/gm, 1)
    await watch.save('src/a.js', SOURCE.replace('unused: () => 0', 'unused: () => 1'))
    await until(watch.terminal, /^All files/gm, 2)
    assert.equal(await watch.end(), 0)
  })

  it('does not start a run for the coverage directory it writes', timeout, async (t) => {
    // The session's own watcher sees the reports written: only it applies Jest's `isValidPath`.
    if (await skipped(t, false)) return
    const watch = await watching(
      ['--watchAll', '--coverage', '--verbose'],
      { 'src/a.js': SOURCE, 'tests/a.test.js': TEST },
      { collectCoverageFrom: ['src/**/*.js'], coverageReporters: ['json-summary'] },
      { realWatcher: true },
    )
    // The report is on disk once the first run has ended and its summary is in the output.
    await until(watch.terminal, /^Tests:/gm, 1)
    const summary = JSON.parse(
      await readFile(watch.project.path('coverage/coverage-summary.json'), 'utf8'),
    ) as Record<string, unknown>
    assert.ok(summary.total)
    // A saved test is the next run, its totals after its renamed test: had the reports started a
    // run, this one would be the third.
    await watch.save('tests/a.test.js', TEST.replace("'adds'", "'adds again'"))
    await until(watch.terminal, /adds again[\s\S]*^Tests:/gm, 1)
    assert.equal(await watch.end(), 0)
    assert.equal(watch.terminal.text.match(/^Tests:/gm)?.length, 2, watch.terminal.text)
  })
})

describe('provino jest --watch --coverage', () => {
  it(
    'counts the changed files and what their tests import, as -o does (runJest.ts L403-L421)',
    timeout,
    async () => {
      const source = (name: string): string => `module.exports = { ${name}: () => 1 }\n`
      const test = (name: string): string =>
        `const { ${name} } = require('../src/${name}.js')\ntest('${name}', () => { expect(${name}()).toBe(1) })\n`
      const watch = await watching(
        ['--watch', '--coverage'],
        {
          'src/a.js': source('a'),
          'src/b.js': source('b'),
          'tests/a.test.js': test('a'),
          'tests/b.test.js': test('b'),
        },
        { collectCoverageFrom: ['src/**/*.js'], coverageReporters: ['text'] },
        {
          // One commit, then `b` changed: what `--watch` (`-o`) selects.
          setup: async (project) => {
            await initRepo(project.dir)
            commitAll(project.dir, 'base')
            await writeFile(
              project.path('src/b.js'),
              'module.exports = { b: () => 1, other: () => 2 }\n',
            )
          },
        },
      )
      await until(watch.terminal, /^All files/gm, 1)
      assert.equal(await watch.end(), 0)
      // The changed source and its test's imports are counted; the untouched pair is not.
      assert.match(watch.terminal.text, /^ *b\.js/m)
      assert.doesNotMatch(watch.terminal.text, /^ *a\.js/m)
    },
  )
})

describe('provino jest --watchAll --collectTests', () => {
  it('collects each file and runs no test, on every run', timeout, async () => {
    const watch = await watching(['--watchAll', '--collectTests'], {
      'tests/a.test.js':
        "describe('group', () => {\n  test('never runs', () => { throw new Error('ran') })\n})\n",
      'tests/b.test.js': passing('b'),
    })
    await until(watch.terminal, /never runs/g, 1)
    await watch.save(
      'tests/a.test.js',
      "describe('group', () => {\n  test('saved never runs', () => { throw new Error('ran') })\n})\n",
    )
    await until(watch.terminal, /saved never runs/g, 1)
    assert.equal(await watch.end(), 0)
    assert.doesNotMatch(watch.terminal.text, /PASS|FAIL/)
    // Each run's own tree and totals: nothing ran, the tests are only counted.
    assert.equal(watch.terminal.text.match(/^Tests: {7}2 total, 2 runnable$/gm)?.length, 2)
    assert.doesNotMatch(watch.terminal.text, /Error: ran/)
  })
})

describe('provino jest --watchAll --detectOpenHandles', () => {
  it('runs every run and prints no handle report, as Jest under watch', timeout, async () => {
    // @jest/core collects the handles in `runJest` but prints them only without watch
    // (cli/index.ts L124-L133); `watch.ts` never reads them.
    const leak = (name: string): string =>
      `test(${JSON.stringify(name)}, () => { setTimeout(() => {}, 20000) })\n`
    const watch = await watching(['--watchAll', '--detectOpenHandles'], {
      'tests/leak.test.js': leak('leaks'),
    })
    await until(watch.terminal, /^Tests:/gm, 1)
    await watch.save('tests/leak.test.js', leak('leaks again'))
    await until(watch.terminal, /^Tests:/gm, 2)
    assert.equal(await watch.end(), 0)
    assert.doesNotMatch(watch.terminal.text, /open handle/)
  })
})

describe('provino jest --watchAll on a jest-light-runner project', () => {
  // Each run appends the pid it ran in. jest-light-runner runs in Jest's own process only when
  // `maxWorkers` is 1 (`-i`); `--detectOpenHandles` alone leaves it in worker threads, which it
  // starts again for each run, so no module a test imports outlives its run.
  const pidTest = (name: string): string =>
    "const { appendFileSync } = require('node:fs')\n" +
    "const { join } = require('node:path')\n" +
    `test(${JSON.stringify(name)}, () => { appendFileSync(join(__dirname, '..', 'pids.txt'), \`\${process.pid}\\n\`) })\n`
  const runner = fileURLToPath(import.meta.resolve('jest-light-runner'))
  const pidsOf = async (path: string): Promise<readonly number[]> =>
    (await readFile(path, 'utf8')).trim().split('\n').map(Number)

  it('--detectOpenHandles runs each run in a worker, not in this process', timeout, async () => {
    const watch = await watching(
      ['--watchAll', '--detectOpenHandles'],
      { 'tests/pid.test.js': pidTest('notes its pid') },
      { runner },
    )
    await until(watch.terminal, /^Tests:/gm, 1)
    await watch.save('tests/pid.test.js', pidTest('notes its pid again'))
    await until(watch.terminal, /^Tests:/gm, 2)
    assert.equal(await watch.end(), 0)
    const pids = await pidsOf(watch.project.path('pids.txt'))
    assert.equal(pids.length, 2)
    assert.ok(!pids.includes(process.pid), 'no run went in band')
  })

  it(
    '-i runs each run in this process, as the light runner does for maxWorkers 1',
    timeout,
    async () => {
      const watch = await watching(
        ['--watchAll', '-i'],
        { 'tests/pid.test.js': pidTest('notes its pid') },
        { runner },
      )
      await until(watch.terminal, /^Tests:/gm, 1)
      await watch.save('tests/pid.test.js', pidTest('notes its pid again'))
      await until(watch.terminal, /^Tests:/gm, 2)
      assert.equal(await watch.end(), 0)
      assert.deepEqual(await pidsOf(watch.project.path('pids.txt')), [process.pid, process.pid])
    },
  )
})
