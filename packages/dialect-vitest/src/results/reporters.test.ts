// T11.16: Vitest 5.0.5's junit and github-actions reporters and the custom-reporter host over a
// run's events, driven by hand. That their output is Vitest's, byte for byte, is held through
// `provino vitest` against the recorded `cli/vitest-junit*`, `cli/vitest-github-actions*` and
// `cli/vitest-custom-reporter`; these cover what one recording can't (an unhandled error, a file
// that failed to load, stdout, the stand-in's refusals, a reporter that throws).
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FileInfo, Reporter, SerializedError, TaskResult } from '@provino/types'
import { describe, expect, it } from 'provino'
import { createVitestGitHubActions, formatMessage } from './github-actions.ts'
import { createVitestJUnit, escapeXML, executionTime, type VitestJUnitOptions } from './junit.ts'
import { loadVitestReporter } from './load-reporter.ts'
import { printVitestError } from './print-error.ts'
import { VitestReporterHostError } from './reported-tasks.ts'
import { createVitestReporterHost, type VitestReporter } from './reporter-host.ts'
import { fileInfo, fileTask, id, suiteTask, taskResult, testTask } from './test-support.ts'

const ROOT = '/root'
const info = fileInfo('a.test.ts')
const fileNode = fileTask(info, [id('s')])
const suite = suiteTask('s', 'group', [id('t1'), id('t2')])
const t1 = testTask('t1', 'passes', ['group', 'passes'], {
  location: { file: 'a.test.ts', line: 2, column: 3 },
  tags: ['fast'],
})
const t2 = testTask('t2', 'fails', ['group', 'fails'])
const failure: SerializedError = {
  name: 'Error',
  message: 'boom',
  stack: `Error: boom\n    at ${ROOT}/a.test.ts:4:11\n    at node:internal/process/task_queues:105:5`,
}
const result = taskResult

type Handlers = Record<string, ((...args: unknown[]) => unknown) | undefined>

interface DriveOptions {
  readonly unhandled?: boolean
  readonly annotate?: boolean
  readonly t1State?: TaskResult['state']
}

/** One file with a passing and a failing test, a console line, and one unhandled error. */
async function drive(reporter: Reporter, options: DriveOptions = {}): Promise<void> {
  const r = reporter as unknown as Handlers
  await r['run:start']?.({ root: ROOT }, [info])
  await r['file:queued']?.(info)
  await r['file:start']?.(info, 1)
  await r['file:collected']?.(info, {
    type: 'file-collect-end',
    tasks: [fileNode, suite, t1, t2],
    errors: [],
  })
  await r['task:start']?.(suite, { type: 'suite-start' })
  for (const [task, state] of [
    [t1, options.t1State ?? 'pass'],
    [t2, 'fail'],
  ] as const) {
    await r['task:start']?.(task, { type: 'test-start' })
    if (task === t1) {
      await r.console?.(info, { type: 'console', taskId: t1.id, stream: 'stdout', text: 'a<b\n' })
      if (options.annotate === true) {
        await r.annotation?.(t1, {
          type: 'annotation',
          testId: t1.id,
          message: 'see <this>',
          kind: 'notice',
          location: { file: `${ROOT}/a.test.ts`, line: 3, column: 5 },
          t: 0,
        })
      }
    }
    await r['task:end']?.(task, {
      type: 'test-end',
      result: result(state, state === 'fail' ? [failure] : []),
    })
  }
  await r['task:end']?.(suite, { type: 'suite-end', result: result('fail') })
  if (options.unhandled !== false)
    await r.unhandled?.(info, {
      type: 'unhandled-error',
      ownerId: null,
      lastTestId: t2.id,
      origin: 'unhandledRejection',
      error: { name: 'TypeError', message: 'late' },
      t: 0,
    })
  await r['file:end']?.({ file: info, state: 'fail', durationMs: 2000, errors: [] })
  await r['run:end']?.({ reason: 'failed', files: [], unhandled: [], durationMs: 1 })
}

/** The junit document a driven run gives. */
async function junitOf(
  options: VitestJUnitOptions = {},
  drive_: (reporter: Reporter) => Promise<void> = (reporter) => drive(reporter),
  run: { readonly roots?: readonly string[]; readonly root?: string } = {},
): Promise<string> {
  let xml = ''
  const reporter = createVitestJUnit(
    {
      roots: run.roots ?? [ROOT],
      root: run.root ?? ROOT,
      now: () => new Date(0),
      write: (text) => {
        xml = text
      },
    },
    { hostname: 'h', ...options },
  )
  await drive_(reporter)
  return xml
}

function hostOf(
  reporters: readonly VitestReporter[],
  config: Readonly<Record<string, unknown>> = { root: ROOT },
  projects: readonly { name: string; root: string; config: Readonly<Record<string, unknown>> }[] = [
    { name: '', root: ROOT, config },
  ],
): Reporter {
  return createVitestReporterHost({
    reporters,
    projects,
    config,
    log: () => {},
    error: () => {},
  })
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

  it('prints a code frame before the diff, an own frame in place of the stack, and a cause that is no object', () => {
    const error = {
      ...failure,
      codeFrame: '> 1 | x',
      diff: '- 1',
      cause: 'plain reason',
    } as unknown as SerializedError
    expect(printVitestError(error, ROOT).output).toBe(
      'Error: boom\n> 1 | x\n\n\n- 1\n\n ❯ a.test.ts:4:11\n\nCaused by: plain reason\n',
    )
    const framed = { ...failure, frame: '  1 | y' } as unknown as SerializedError
    expect(printVitestError(framed, ROOT).output).toBe('Error: boom\n  1 | y\n')
  })

  it("names the file an unhandled error came from and the last test, as Vitest's runtime tags it", () => {
    const printed = printVitestError({ name: 'TypeError', message: 'late' }, ROOT, {
      testPath: `${ROOT}/sub/a.test.ts`,
      testName: 'fails',
    })
    expect(printed.output).toBe(
      'TypeError: late\n' +
        'This error originated in "sub/a.test.ts" test file. It doesn\'t mean the error was thrown inside the file itself, but while it was running.\n' +
        'The last test to run before this error was "fails". This means either:\n' +
        '- the error was thrown while Vitest was running this test, or\n' +
        '- the error was thrown after the test completed, and this was the most recent test at that point.\n',
    )
  })

  it('takes the nearest frame only under the root directory, not a sibling that shares its prefix', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'provino-vitest-near-')))
    try {
      const root = join(dir, 'app')
      await mkdir(join(dir, 'app-other'), { recursive: true })
      await mkdir(root, { recursive: true })
      await writeFile(join(dir, 'app-other', 'x.ts'), '')
      await writeFile(join(root, 'y.ts'), '')
      const stack = `Error: e\n    at ${dir}/app-other/x.ts:1:1\n    at ${root}/y.ts:2:2`
      const printed = printVitestError({ name: 'Error', message: 'e', stack }, root)
      expect(printed.nearest?.file).toBe(join(root, 'y.ts'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('the junit reporter', () => {
  it('escapes, formats times and writes an unhandled-errors suite', async () => {
    expect(escapeXML('<a & "b" \'c\'>')).toBe('&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;')
    expect(executionTime(1500)).toBe('1.5')
    expect(executionTime(1)).toBe('0.001')
    const xml = await junitOf()
    expect(xml).toContain(
      '<testsuites name="vitest tests" tests="3" failures="1" errors="1" time="2">',
    )
    expect(xml).toContain('<system-out>\na&lt;b\n\n            </system-out>')
    expect(xml).toContain('<testcase classname="a.test.ts" name="group &gt; fails" time="1.5">')
    expect(xml).toContain('<failure message="boom" type="Error">\nError: boom\n ❯ a.test.ts:4:11\n')
    expect(xml).toContain(
      '<testsuite name="vitest unhandled errors" timestamp="1970-01-01T00:00:00.000Z"',
    )
  })

  it("titles an unhandled error with Vitest's type, names its file, and prints where it came from", async () => {
    const xml = await junitOf({ addFileAttribute: true })
    expect(xml).toContain(
      '<testcase classname="vitest unhandled errors" file="a.test.ts" name="Unhandled Rejection: late" time="0">',
    )
    expect(xml).toContain(
      'This error originated in &quot;a.test.ts&quot; test file. It doesn&apos;t mean the error was thrown inside the file itself, but while it was running.',
    )
    expect(xml).toContain('The last test to run before this error was &quot;fails&quot;.')
    // Without the option, no `file`.
    expect(await junitOf()).toContain(
      '<testcase classname="vitest unhandled errors" name="Unhandled Rejection: late" time="0">',
    )
  })

  it("sorts unhandled errors by file, then Vitest's type, name and message", async () => {
    const other: FileInfo = { ...info, fileId: id('g'), path: 'b.test.ts' }
    const xml = await junitOf({}, async (reporter) => {
      const r = reporter as unknown as Handlers
      await r['run:start']?.({}, [info, other])
      const unhandled = (file: FileInfo | null, origin: string, name: string): unknown =>
        r.unhandled?.(file, {
          type: 'unhandled-error',
          ownerId: null,
          lastTestId: null,
          origin,
          error: { name, message: 'x' },
          t: 0,
        })
      await unhandled(other, 'uncaughtException', 'Error')
      await unhandled(info, 'unhandledRejection', 'Error')
      await unhandled(info, 'uncaughtException', 'Error')
      await unhandled(null, 'runner', 'RangeError')
      await r['run:end']?.({ reason: 'failed', files: [], unhandled: [], durationMs: 1 })
    })
    const names = [...xml.matchAll(/classname="vitest unhandled errors" name="([^"]+)"/g)].map(
      (match) => match[1],
    )
    expect(names).toEqual([
      'Unhandled Error: x',
      'Uncaught Exception: x',
      'Unhandled Rejection: x',
      'Uncaught Exception: x',
    ])
  })

  it("writes a test's annotations as properties after its skip mark and before its failure", async () => {
    const xml = await junitOf({}, (reporter) =>
      drive(reporter, { annotate: true, t1State: 'fail' }),
    )
    const start = xml.indexOf('<testcase classname="a.test.ts" name="group &gt; passes"')
    const block = xml.slice(start, xml.indexOf('</testcase>', start))
    expect(block).toContain(
      '            <properties>\n' +
        '                <property name="notice" value="see &lt;this&gt;">\n' +
        '                </property>\n' +
        '            </properties>\n' +
        '            <failure',
    )
    expect(block.indexOf('</system-out>')).toBeLessThan(block.indexOf('<properties>'))
  })

  it('counts a test skipped at run time (`ctx.skip()`) as skipped', async () => {
    const xml = await junitOf({}, (reporter) =>
      drive(reporter, { unhandled: false, t1State: 'skip' }),
    )
    expect(xml).toContain('tests="2" failures="1" errors="0" skipped="1"')
    expect(xml).toContain('<skipped/>')
  })

  it("fills {filename} with the path from the file's own project root, the run's root everywhere else", async () => {
    const xml = await junitOf(
      { classnameTemplate: '{filename}|{filepath}' },
      (reporter) => drive(reporter, { unhandled: false }),
      { roots: [join(ROOT, 'pkg')], root: ROOT },
    )
    expect(xml).toContain('<testsuite name="pkg/a.test.ts"')
    expect(xml).toContain(
      '<testcase classname="a.test.ts|/root/pkg/a.test.ts" name="group &gt; passes"',
    )
  })

  it('reports a file that failed to load as one failed testcase', async () => {
    const xml = await junitOf({}, async (reporter) => {
      const r = reporter as unknown as Handlers
      await r['run:start']?.({}, [info])
      await r['file:collected']?.(info, { tasks: [], errors: [failure], loadFailed: true })
      await r['file:end']?.({ file: info, state: 'fail', durationMs: 0, errors: [failure] })
      await r['run:end']?.({ reason: 'failed', files: [], unhandled: [], durationMs: 1 })
    })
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
        root: ROOT,
        name: 'web',
        log: (text) => {
          lines.push(text)
        },
        warn: () => {},
        env: { GITHUB_STEP_SUMMARY: join(dir, 'summary.md') },
      })
      await drive(reporter, { unhandled: false })
      expect(lines).toEqual([])
      const summary = await readFile(join(dir, 'summary.md'), 'utf8')
      expect(summary.startsWith('## (web) Vitest Test Report\n')).toBe(true)
      expect(summary).toContain('- **Test Results**: ❌ **1 failure** · ✅ **1 pass** · 2 total\n')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('writes every error annotation of the run in one write', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'provino-vitest-gha-')))
    try {
      await writeFile(join(dir, 'a.test.ts'), '')
      const lines: string[] = []
      const at = (line: number) => `    at ${dir}/a.test.ts:${line}:1`
      const reporter = createVitestGitHubActions({
        roots: [dir],
        root: dir,
        log: (text) => {
          lines.push(text)
        },
        warn: () => {},
        env: {},
      })
      const r = reporter as unknown as Handlers
      await r['run:start']?.({}, [info])
      await r['file:collected']?.(info, { tasks: [fileNode, suite, t1, t2], errors: [] })
      for (const [task, line] of [
        [t1, 2],
        [t2, 3],
      ] as const) {
        const error = { name: 'Error', message: `e${line}`, stack: `Error: e${line}\n${at(line)}` }
        await r['task:end']?.(task, { type: 'test-end', result: result('fail', [error]) })
      }
      await r['file:end']?.({ file: info, state: 'fail', durationMs: 1, errors: [] })
      await r['run:end']?.({ reason: 'failed', files: [], unhandled: [], durationMs: 1 })
      expect(lines).toHaveLength(1)
      expect(lines[0]?.match(/^::error /gm)).toHaveLength(2)
      expect(lines[0]?.startsWith('\n::error file=')).toBe(true)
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
    await drive(hostOf([reporter]))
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
    const state = vitest.state as Record<string, unknown> & {
      getReportedEntityById(id: string): { type: string } | undefined
    }
    expect(state.getReportedEntityById('t1')?.type).toBe('test')
    expect(() => state.idMap).toThrow('vitest.state.idMap is not hosted')
    const logger = vitest.logger as Record<string, unknown>
    expect(() => logger.printBanner).toThrow('vitest.logger.printBanner is not hosted')
  })

  it('calls every reporter for a hook one of them threw in, then fails with the first error', async () => {
    const seen: string[] = []
    const host = hostOf([
      {
        onTestCaseResult() {
          throw new Error('first broke')
        },
      },
      {
        onTestCaseResult(t: { name: string }) {
          seen.push(t.name)
        },
      },
    ])
    const r = host as unknown as Handlers
    await r['run:start']?.({}, [info])
    await r['file:collected']?.(info, { tasks: [fileNode, suite, t1, t2], errors: [] })
    await expect(
      Promise.resolve(r['task:end']?.(t1, { type: 'test-end', result: result('pass') })),
    ).rejects.toThrow('first broke')
    expect(seen).toEqual(['passes'])
  })

  it("starts a module even when a reporter's onTestModuleCollected threw", async () => {
    const seen: string[] = []
    const host = hostOf([
      {
        onTestModuleCollected() {
          throw new Error('collect broke')
        },
        onTestModuleStart() {
          seen.push('start')
        },
      },
    ])
    const r = host as unknown as Handlers
    await r['run:start']?.({}, [info])
    await expect(
      Promise.resolve(r['file:collected']?.(info, { tasks: [fileNode], errors: [] })),
    ).rejects.toThrow('collect broke')
    expect(seen).toEqual(['start'])
  })

  it('initialises every reporter when one onInit throws', async () => {
    const seen: string[] = []
    const host = hostOf([
      {
        onInit() {
          throw new Error('init broke')
        },
      },
      {
        onInit() {
          seen.push('second')
        },
        onTestRunStart() {
          seen.push('run start')
        },
      },
    ])
    const r = host as unknown as Handlers
    await expect(Promise.resolve(r['run:start']?.({}, [info]))).rejects.toThrow('init broke')
    expect(seen).toEqual(['second'])
  })

  it('ends the run with every queued module, one that never started among them', async () => {
    const states: string[] = []
    const later: FileInfo = { ...info, fileId: id('g'), path: 'b.test.ts' }
    const host = hostOf([
      {
        onTestRunEnd(modules: readonly { relativeModuleId: string; state(): string }[]) {
          for (const m of modules) states.push(`${m.relativeModuleId} ${m.state()}`)
        },
      },
    ])
    const r = host as unknown as Handlers
    await r['run:start']?.({}, [info, later])
    await r['file:queued']?.(info)
    await r['file:queued']?.(later)
    await r['file:start']?.(info, 1)
    await r['file:end']?.({ file: info, state: 'fail', durationMs: 1, errors: [] })
    await r['run:end']?.({ reason: 'interrupted', files: [], unhandled: [], durationMs: 1 })
    expect(states).toEqual(['a.test.ts failed', 'b.test.ts pending'])
  })

  it('reads the reported tasks as Vitest builds them', async () => {
    const entities: Record<string, Record<string, unknown>> = {}
    const take = (t: Record<string, unknown> & { name?: string; type: string }) => {
      entities[t.name ?? t.type] = t
    }
    const reporter = { onTestCaseResult: take, onTestModuleEnd: take }
    await drive(hostOf([reporter], { root: ROOT, slowTestThreshold: 2000 }))
    const passes = entities.passes as Record<string, unknown> & {
      diagnostic(): { slow: boolean }
      benchmarks(): unknown[]
      toTestSpecification(): unknown
    }
    // 1,500 ms is under the project's `slowTestThreshold`.
    expect(passes.diagnostic().slow).toBe(false)
    // No `includeTaskLocation`: Vitest's collector records no location.
    expect(passes.location).toBeUndefined()
    expect(passes.tags).toEqual(['fast'])
    expect(passes.benchmarks()).toEqual([])
    expect(() => passes.toTestSpecification()).toThrow('TestCase.toTestSpecification is not hosted')
    const module = entities.module as Record<string, unknown> & {
      toTestSpecification(): unknown
    }
    expect(() => module.toTestSpecification()).toThrow(
      'TestModule.toTestSpecification is not hosted',
    )
    const located: Record<string, unknown> = {}
    await drive(
      hostOf([{ onTestCaseResult: (t: { name: string }) => (located[t.name] = t) }], {
        root: ROOT,
        includeTaskLocation: true,
      }),
    )
    expect((located.passes as { location: unknown }).location).toEqual({ line: 2, column: 3 })
    expect((located.passes as { diagnostic(): { slow: boolean } }).diagnostic().slow).toBe(true)
  })

  it("gives a module's collection errors once", async () => {
    let errors: readonly SerializedError[] = []
    const host = hostOf([
      { onTestModuleEnd: (m: { errors(): readonly SerializedError[] }) => (errors = m.errors()) },
    ])
    const r = host as unknown as Handlers
    await r['run:start']?.({}, [info])
    await r['file:collected']?.(info, { tasks: [], errors: [failure], loadFailed: true })
    await r['file:end']?.({ file: info, state: 'fail', durationMs: 0, errors: [failure] })
    expect(errors).toEqual([failure])
  })

  it('lists every project of the run, and finds each by name', async () => {
    let vitest: Record<string, unknown> = {}
    const host = hostOf(
      [{ onInit: (given: Record<string, unknown>) => (vitest = given) }],
      { root: ROOT },
      [
        { name: 'web', root: join(ROOT, 'web'), config: { root: join(ROOT, 'web') } },
        { name: 'api', root: join(ROOT, 'api'), config: { root: join(ROOT, 'api') } },
      ],
    )
    await (host as unknown as Handlers)['run:start']?.({}, [])
    const projects = vitest.projects as readonly { name: string }[]
    expect(projects.map((project) => project.name)).toEqual(['web', 'api'])
    const byName = vitest.getProjectByName as (name: string) => { config: { root: string } }
    expect(byName('api').config.root).toBe(join(ROOT, 'api'))
  })
})

describe('loadVitestReporter', () => {
  it('loads a TypeScript module, a CommonJS default and a package by its import condition', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'provino-vitest-load-')))
    try {
      await writeFile(
        join(root, 'ts-reporter.ts'),
        'export default class R { readonly label: string; constructor(o: { label: string }) { this.label = o.label } }\n',
      )
      await writeFile(
        join(root, 'cjs-reporter.cjs'),
        'Object.defineProperty(exports, "__esModule", { value: true }); exports.default = class { constructor(o) { this.label = "cjs " + o.label } }\n',
      )
      const pkg = join(root, 'node_modules', 'esm-reporter')
      await mkdir(pkg, { recursive: true })
      await writeFile(
        join(pkg, 'package.json'),
        JSON.stringify({
          name: 'esm-reporter',
          exports: { '.': { import: './esm.mjs', require: './cjs.cjs' } },
        }),
      )
      await writeFile(
        join(pkg, 'esm.mjs'),
        'export default class { constructor() { this.label = "esm" } }\n',
      )
      await writeFile(
        join(pkg, 'cjs.cjs'),
        'module.exports = class { constructor() { this.label = "wrong" } }\n',
      )
      const label = async (specifier: string) =>
        ((await loadVitestReporter(specifier, { label: 'x' }, root)) as { label?: string }).label
      expect(await label('./ts-reporter.ts')).toBe('x')
      expect(await label('./cjs-reporter.cjs')).toBe('cjs x')
      expect(await label('esm-reporter')).toBe('esm')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('throws VITEST_REPORTER_LOAD naming the specifier as given, with the cause', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'provino-vitest-load-')))
    try {
      await writeFile(join(root, 'no-default.ts'), 'export const x = 1\n')
      const failed = await loadVitestReporter('./missing.ts', {}, root).catch(
        (error: unknown) => error,
      )
      expect(failed).toBeInstanceOf(VitestReporterHostError)
      expect((failed as VitestReporterHostError).code).toBe('VITEST_REPORTER_LOAD')
      expect((failed as Error).message).toBe('Failed to load custom Reporter from ./missing.ts')
      expect((failed as Error).cause).toBeInstanceOf(Error)
      await expect(loadVitestReporter('no-such-package', {}, root)).rejects.toThrow(
        'Failed to load custom Reporter from no-such-package',
      )
      await expect(loadVitestReporter('./no-default.ts', {}, root)).rejects.toThrow(
        'Custom reporter loaded from ./no-default.ts was not the default export',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
