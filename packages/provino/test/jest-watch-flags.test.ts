// `provino jest --watchAll` with `--coverage`, `--collectTests` and `--detectOpenHandles` (a
// session on a pipe, in this process, a saved file starting the second run): Jest 30.5.2 refuses
// none of them under watch (jest-core's `watch.ts` and `runJest.ts` read them on every run), so
// each run collects, lists or reports as the same run without `--watch` does. The `watch/*`
// goldens of the same flags (`coverage-all`, `coverage-changed`, `collect-tests`,
// `detect-open-handles`) are `jest-watch.test.ts`'s.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { afterAll, describe, it } from 'provino'
import { jestConfigJson, makeProject, passing } from './support.ts'
import { FakeStdin, FakeTerminal, runJestCommand, SESSION_MS } from './watch-goldens.ts'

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
) {
  const project = await makeProject({
    'jest.config.json': jestConfigJson(undefined, jest),
    ...files,
  })
  projects.push(project)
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
    watchChanges: (given: Sink) => {
      sink = given
      return { close: () => undefined }
    },
  })
  return {
    project,
    terminal,
    /** Saves `name` (new text) and says so to the session. */
    async save(name: string, text: string): Promise<void> {
      await writeFile(project.path(name), text)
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

  it('does not start a run for the coverage directory it writes', timeout, async () => {
    const watch = await watching(
      ['--watchAll', '--coverage'],
      { 'src/a.js': SOURCE, 'tests/a.test.js': TEST },
      { collectCoverageFrom: ['src/**/*.js'], coverageReporters: ['json-summary'] },
    )
    // The report is on disk once the first run has ended and its summary is in the output.
    await until(watch.terminal, /^Tests:/gm, 1)
    const summary = JSON.parse(
      await readFile(watch.project.path('coverage/coverage-summary.json'), 'utf8'),
    ) as Record<string, unknown>
    assert.ok(summary.total)
    assert.equal(await watch.end(), 0)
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
      const files = {
        'src/a.js': source('a'),
        'src/b.js': source('b'),
        'tests/a.test.js': test('a'),
        'tests/b.test.js': test('b'),
      }
      const project = await makeProject({
        'jest.config.json': jestConfigJson(undefined, {
          collectCoverageFrom: ['src/**/*.js'],
          coverageReporters: ['text'],
        }),
        ...files,
      })
      projects.push(project)
      const git = (...args: string[]): void => {
        execFileSync(
          'git',
          [
            '-c',
            'user.name=t',
            '-c',
            'user.email=t@example.invalid',
            '-c',
            'commit.gpgsign=false',
            ...args,
          ],
          { cwd: project.dir, env: { PATH: process.env.PATH ?? '', HOME: project.dir } },
        )
      }
      git('init', '-q')
      git('add', '-A')
      git('commit', '-q', '-m', 'base')
      await writeFile(project.path('src/b.js'), `module.exports = { b: () => 1, other: () => 2 }\n`)
      const terminal = new FakeTerminal(false)
      const controller = new AbortController()
      const result = runJestCommand(
        ['--config', project.path('jest.config.json'), '--watch', '--coverage'],
        {
          stdout: terminal,
          stderr: terminal,
          cwd: project.dir,
          env: { TERM: 'xterm-256color', NO_COLOR: '1' },
          stdin: new FakeStdin(),
          signal: controller.signal,
          watchChanges: () => ({ close: () => undefined }),
        },
      )
      await until(terminal, /^All files/gm, 1)
      controller.abort()
      assert.equal(await result, 0)
      // The changed source and its test's imports are counted; the untouched pair is not.
      assert.match(terminal.text, /^ *b\.js/m)
      assert.doesNotMatch(terminal.text, /^ *a\.js/m)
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
  it('reports what each run left open, in band', timeout, async () => {
    const leak = (name: string): string =>
      `test(${JSON.stringify(name)}, () => { setTimeout(() => {}, 20000) })\n`
    const watch = await watching(['--watchAll', '--detectOpenHandles'], {
      'tests/leak.test.js': leak('leaks'),
    })
    const HEADER =
      /Jest has detected the following 1 open handle potentially keeping Jest from exiting/g
    await until(watch.terminal, HEADER, 1)
    await watch.save('tests/leak.test.js', leak('leaks again'))
    await until(watch.terminal, HEADER, 2)
    assert.equal(await watch.end(), 0)
    assert.match(watch.terminal.text, /tests\/leak\.test\.js/)
  })
})
