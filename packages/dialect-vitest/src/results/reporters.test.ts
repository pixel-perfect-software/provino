// T11.16: Vitest 5.0.5's junit and github-actions reporters and the custom-reporter host over a
// run's events, driven by hand. That their output is Vitest's, byte for byte, is held through
// `provino vitest` against the recorded `cli/vitest-junit*`, `cli/vitest-github-actions` and
// `cli/vitest-custom-reporter`; these cover what one recording can't (an unhandled error, a file
// that failed to load, stdout, the stand-in's refusals).
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  FileInfo,
  FileTask,
  Reporter,
  SerializedError,
  SuiteTask,
  TaskId,
  TaskResult,
  TestTask,
} from '@provino/types'
import { describe, expect, it } from 'provino'
import { createVitestGitHubActions, formatMessage } from './github-actions.ts'
import { createVitestJUnit, escapeXML, executionTime } from './junit.ts'
import { printVitestError } from './print-error.ts'
import { VitestReporterHostError } from './reported-tasks.ts'
import { createVitestReporterHost } from './reporter-host.ts'

const id = (text: string): TaskId => text as TaskId
const ROOT = '/root'
const info: FileInfo = { fileId: id('f'), path: 'a.test.ts', project: '', projectIndex: 0 }
const base = { fileId: id('f'), mode: 'run', location: null, tags: [], meta: {} } as const
const fileTask: FileTask = {
  ...base,
  id: id('f'),
  parentId: null,
  name: 'a.test.ts',
  type: 'file',
  path: 'a.test.ts',
  projectName: '',
  children: [id('s')],
}
const suite: SuiteTask = {
  ...base,
  id: id('s'),
  parentId: id('f'),
  name: 'group',
  type: 'suite',
  children: [id('t1'), id('t2')],
  each: false,
  concurrent: false,
  shuffle: false,
}
const test = (testId: string, name: string, extra: Partial<TestTask> = {}): TestTask => ({
  ...base,
  id: id(testId),
  parentId: id('s'),
  name,
  type: 'test',
  fullName: ['group', name],
  dupIndex: 0,
  each: false,
  concurrent: false,
  expectFail: false,
  timeoutMs: 5000,
  retry: 0,
  repeats: 0,
  ...extra,
})
const t1 = test('t1', 'passes', { location: { file: 'a.test.ts', line: 2, column: 3 } })
const t2 = test('t2', 'fails')
const failure: SerializedError = {
  name: 'Error',
  message: 'boom',
  stack: `Error: boom\n    at ${ROOT}/a.test.ts:4:11\n    at node:internal/process/task_queues:105:5`,
}
const result = (state: TaskResult['state'], errors: TaskResult['errors'] = []): TaskResult => ({
  state,
  durationMs: 1500,
  startTime: 0,
  errors,
  retryErrors: [],
  attempts: 1,
  repeatIndex: 0,
  assertions: 0,
  passingAssertions: 0,
})

type Handlers = Record<string, ((...args: unknown[]) => unknown) | undefined>

/** One file with a passing and a failing test, a console line, and one unhandled error. */
async function drive(reporter: Reporter, unhandled = true): Promise<void> {
  const r = reporter as unknown as Handlers
  await r['run:start']?.({ root: ROOT }, [info])
  await r['file:queued']?.(info)
  await r['file:start']?.(info, 1)
  await r['file:collected']?.(info, {
    type: 'file-collect-end',
    tasks: [fileTask, suite, t1, t2],
    errors: [],
  })
  await r['task:start']?.(suite, { type: 'suite-start' })
  for (const [task, state] of [
    [t1, 'pass'],
    [t2, 'fail'],
  ] as const) {
    await r['task:start']?.(task, { type: 'test-start' })
    if (task === t1) {
      await r.console?.(info, { type: 'console', taskId: t1.id, stream: 'stdout', text: 'a<b\n' })
    }
    await r['task:end']?.(task, {
      type: 'test-end',
      result: result(state, state === 'fail' ? [failure] : []),
    })
  }
  await r['task:end']?.(suite, { type: 'suite-end', result: result('fail') })
  if (unhandled)
    await r.unhandled?.(null, {
      type: 'unhandled-error',
      error: { name: 'TypeError', message: 'late' },
    })
  await r['file:end']?.({ file: info, state: 'fail', durationMs: 2000, errors: [] })
  await r['run:end']?.({ reason: 'failed', files: [], unhandled: [], durationMs: 1 })
}

describe('printVitestError', () => {
  it('prints the name, the message and the project frames, and finds the nearest one', () => {
    const printed = printVitestError(
      { ...failure, diff: '- 1\n+ 2', cause: { name: 'Error', message: 'inner' } },
      ROOT,
    )
    expect(printed.output).toBe(
      'Error: boom\n\n- 1\n+ 2\n\n ❯ a.test.ts:4:11\n\nCaused by: Error: inner\n',
    )
    // The file is not on disk, so no frame is the nearest (Vitest asks its module graph).
    expect(printed.nearest).toBeUndefined()
  })
})

describe('the junit reporter', () => {
  it('escapes, formats times and writes an unhandled-errors suite', async () => {
    expect(escapeXML('<a & "b" \'c\'>')).toBe('&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;')
    expect(executionTime(1500)).toBe('1.5')
    expect(executionTime(1)).toBe('0.001')
    const junit = createVitestJUnit(
      { roots: [ROOT], root: ROOT, now: () => new Date(0) },
      { hostname: 'h' },
    )
    await drive(junit.reporter)
    const xml = junit.xml()
    expect(xml).toContain(
      '<testsuites name="vitest tests" tests="3" failures="1" errors="1" time="2">',
    )
    expect(xml).toContain('<system-out>\na&lt;b\n\n            </system-out>')
    expect(xml).toContain('<testcase classname="a.test.ts" name="group &gt; fails" time="1.5">')
    expect(xml).toContain('<failure message="boom" type="Error">\nError: boom\n ❯ a.test.ts:4:11\n')
    expect(xml).toContain(
      '<testsuite name="vitest unhandled errors" timestamp="1970-01-01T00:00:00.000Z"',
    )
    expect(xml).toContain(
      '<testcase classname="vitest unhandled errors" name="TypeError: late" time="0">',
    )
  })

  it('reports a file that failed to load as one failed testcase', async () => {
    const junit = createVitestJUnit({ roots: [ROOT], root: ROOT }, { hostname: 'h' })
    const r = junit.reporter as unknown as Handlers
    await r['run:start']?.({}, [info])
    await r['file:collected']?.(info, { tasks: [], errors: [failure], loadFailed: true })
    await r['file:end']?.({ file: info, state: 'fail', durationMs: 0, errors: [failure] })
    const xml = junit.xml()
    expect(xml).toContain('tests="1" failures="1"')
    expect(xml).toContain('<testcase classname="a.test.ts" name="a.test.ts" time="0">')
  })
})

describe('the github-actions reporter', () => {
  it('escapes a workflow command', () => {
    expect(
      formatMessage({ command: 'error', properties: { file: 'a:b,c' }, message: '50%\n' }),
    ).toBe('::error file=a%3Ab%2Cc::50%25%0A')
  })

  it('writes no annotation without a nearest frame, and appends the summary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'provino-vitest-gha-'))
    try {
      const lines: string[] = []
      const reporter = createVitestGitHubActions({
        roots: [ROOT],
        name: 'web',
        log: (text) => {
          lines.push(text)
        },
        warn: () => {},
        env: { GITHUB_STEP_SUMMARY: join(dir, 'summary.md') },
      })
      await drive(reporter, false)
      expect(lines).toEqual([])
      const summary = await readFile(join(dir, 'summary.md'), 'utf8')
      expect(summary.startsWith('## (web) Vitest Test Report\n')).toBe(true)
      expect(summary).toContain('- **Test Results**: ❌ **1 failure** · ✅ **1 pass** · 2 total\n')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('the custom-reporter host', () => {
  it('calls the hooks in order with the reported tasks, and the stand-in refuses what it lacks', async () => {
    const calls: string[] = []
    let vitest: Record<string, unknown> = {}
    const reporter = {
      onInit(given: Record<string, unknown>) {
        vitest = given
        calls.push('onInit')
      },
      onTestModuleCollected(m: { children: { size: number } }) {
        calls.push(`collected ${m.children.size}`)
      },
      onTestCaseResult(t: { fullName: string; result(): { state: string } }) {
        calls.push(`result ${t.fullName} ${t.result().state}`)
      },
      onUserConsoleLog(log: { content: string }) {
        calls.push(`log ${log.content.trim()}`)
      },
      onTestRunEnd(
        modules: readonly { state(): string }[],
        errors: readonly unknown[],
        reason: string,
      ) {
        calls.push(`end ${modules.map((m) => m.state()).join()} ${errors.length} ${reason}`)
      },
    }
    const host = createVitestReporterHost({
      reporters: [reporter],
      roots: [ROOT],
      config: { root: ROOT },
      log: () => {},
      error: () => {},
    })
    await drive(host)
    expect(calls).toEqual([
      'onInit',
      'collected 1',
      'log a<b',
      'result group > passes passed',
      'result group > fails failed',
      'end failed 1 failed',
    ])
    expect((vitest.config as { root: string }).root).toBe(ROOT)
    expect(() => vitest.createReport).toThrow(VitestReporterHostError)
    expect(() => vitest.createReport).toThrow('vitest.createReport is not hosted')
    const state = vitest.state as {
      getReportedEntityById(id: string): { type: string } | undefined
    }
    expect(state.getReportedEntityById('t1')?.type).toBe('test')
  })
})
