import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, test } from 'provino'
import type { ExecOutcome, ExecProcess, ExecRequest } from '../exec.ts'
import { fakeCommand, fakeCorpusHost } from '../internal/fake-corpus.ts'
import { scratch } from '../internal/test-helpers.ts'
import { measureFloor } from './measure.ts'

const SUMMARY = 'Tests:       1 failed, 99 passed, 100 total'

async function heldTree(t: Parameters<typeof scratch>[0]) {
  const dir = await scratch(t, 'floor-measure-')
  const host = fakeCorpusHost(dir)
  const { repo, subject } = await host.subject('timer-bound')
  const held = await host.hold(repo, subject, await host.prepareCandidate())
  await mkdir(held.cwd, { recursive: true })
  return held
}

// The report a run writes: Jest's keys, one entry per file.
function report(files: readonly { name: string; start: number; end: number }[]): string {
  return JSON.stringify({
    startTime: 0,
    success: true,
    wasInterrupted: false,
    numTotalTests: 1,
    snapshot: {},
    testResults: files.map((file) => ({
      name: file.name,
      message: '',
      status: 'passed',
      startTime: file.start,
      endTime: file.end,
      assertionResults: [],
    })),
  })
}

const flag = (argv: readonly string[], name: string): string | undefined =>
  argv.find((arg) => arg.startsWith(name))?.slice(name.length)

interface Seen {
  readonly request: ExecRequest
  readonly probeExists: boolean
  readonly probeText: string
}

// An exec that plays a runner: it writes the probe's events and the report into the directories
// the request names, as the preload and the runner would.
function playing(
  held: Awaited<ReturnType<typeof heldTree>>,
  script: (request: ExecRequest) => {
    readonly exitCode?: number
    readonly outputTail?: string
    readonly events?: string
    readonly files?: { name: string; start: number; end: number }[]
    readonly noReport?: boolean
  },
): { exec: ExecProcess; seen: Seen[] } {
  const seen: Seen[] = []
  const exec: ExecProcess = async (request): Promise<ExecOutcome> => {
    const probe = flag(request.argv, '--import=')
    const probePath = probe === undefined ? '' : new URL(probe).pathname
    seen.push({
      request,
      probeExists: existsSync(probePath),
      probeText: existsSync(probePath) ? await readFile(probePath, 'utf8') : '',
    })
    const plan = script(request)
    const out = request.env.PROVINO_BENCH_FLOOR_OUT
    if (out !== undefined) {
      await writeFile(join(out, 'events.jsonl'), plan.events ?? '')
      const path = flag(request.argv, '--outputFile=')
      if (path !== undefined && plan.noReport !== true) {
        await writeFile(path, report(plan.files ?? []))
      }
    }
    return {
      exitCode: plan.exitCode ?? 0,
      wallMs: 1,
      ...(plan.outputTail === undefined ? {} : { outputTail: plan.outputTail }),
    }
  }
  void held
  return { exec, seen }
}

const options = (exec: ExecProcess, held: Awaited<ReturnType<typeof heldTree>>) => ({
  exec,
  request: (argv: readonly string[]) => ({
    argv,
    cwd: held.cwd,
    env: held.env,
    envOnly: true,
    onGroup: (pgid: number) => held.recordGroup(pgid),
  }),
  timeoutMs: 5000,
  slots: 2,
  log: () => undefined,
})

const subjectsOf = (held: Awaited<ReturnType<typeof heldTree>>) =>
  [
    { runner: 'jest', isolation: 'runner-default', command: held.jest },
    {
      runner: 'provino:jest',
      isolation: 'realm',
      command: held.provino ?? held.jest,
      expectedExit: { exitCode: 1, tests: { total: 100, failed: 1 } },
    },
  ] as const

describe('measureFloor', () => {
  test('runs each subject in band with the probe preloaded and reads the floor from its events and report', async (t) => {
    const held = await heldTree(t)
    const files = [
      { name: join(held.cwd, 'src/a.test.ts'), start: 1000, end: 1150 },
      { name: join(held.cwd, 'src/b.test.ts'), start: 1150, end: 1400 },
    ]
    const events = [
      { k: 't', s: 1000, e: 1100 },
      { k: 'c', s: 1200, e: 1300 },
      { k: 't', s: 9000, e: 9100 },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n')
    const { exec, seen } = playing(held, () => ({ events, files }))
    const floor = await measureFloor(held, 'timer-bound', subjectsOf(held), options(exec, held))
    expect(floor).toMatchObject({
      benchId: 'timer-bound',
      method: 'real-timers-and-children-in-band',
      slots: 2,
    })
    const [jest, provino] = floor.readings
    expect(jest).toMatchObject({
      runner: 'jest',
      version: '30.2.0',
      isolation: 'runner-default',
      ok: true,
      files: 2,
      floorMs: 100,
      criticalPathMs: 100,
      criticalPathFile: 'src/a.test.ts',
      workMs: 200,
      timersMs: 100,
      childrenMs: 100,
      droppedEvents: 1,
    })
    expect(provino).toMatchObject({ runner: 'provino:jest', isolation: 'realm', ok: true })

    // The exact command: the subject's own argv plus the report flags, in band, with the probe.
    expect(seen.length).toBe(2)
    const [first] = seen
    const probe = join(held.runDir, 'floor', 'probe.mts')
    expect(first?.request.argv.slice(0, 2)).toEqual([
      '/node',
      `--import=${pathToFileURL(probe).href}`,
    ])
    expect(first?.request.argv.slice(2, 5)).toEqual([held.jest.bin, '--ci', '--runInBand'])
    expect(first?.request.argv.slice(5, 6)).toEqual(['--json'])
    expect(flag(first?.request.argv ?? [], '--outputFile=')).toBe(
      join(held.runDir, 'floor', 'jest', 'report.json'),
    )
    expect(first?.request.env).toEqual({
      ...held.env,
      PROVINO_BENCH_FLOOR_OUT: join(held.runDir, 'floor', 'jest'),
      PROVINO_BENCH_FLOOR_ROOTS: [...new Set([held.cwd, await realpath(held.cwd)])].join(delimiter),
    })
    expect(first?.request.envOnly).toBe(true)
    expect(first?.request.timeoutMs).toBe(5000)
    // The probe is the one this package ships, copied where the runner can read it.
    expect(first?.probeExists).toBe(true)
    expect(first?.probeText).toContain('installFloorProbe')
    // Nothing is left in the run directory.
    expect(existsSync(join(held.runDir, 'floor'))).toBe(false)
  })

  test('a run that fails, times out or leaves no report is a reading with a problem, never a throw', async (t) => {
    const held = await heldTree(t)
    const run = async (script: Parameters<typeof playing>[1]) => {
      const { exec } = playing(held, script)
      return (await measureFloor(held, 'timer-bound', subjectsOf(held), options(exec, held)))
        .readings
    }
    const failed = await run(() => ({ exitCode: 2 }))
    expect(failed.map((reading) => [reading.ok, reading.problem])).toEqual([
      [false, 'the in-band run exited 2'],
      [false, 'the in-band run exited 2'],
    ])
    expect((await run(() => ({ exitCode: 124 })))[0]).toMatchObject({
      ok: false,
      problem: 'timed out',
    })
    expect((await run(() => ({ noReport: true })))[0]?.ok).toBe(false)
  })

  test("a Provino run that matches the stored run's failures passes; Jest's must exit 0", async (t) => {
    const held = await heldTree(t)
    const { exec } = playing(held, () => ({ exitCode: 1, outputTail: SUMMARY }))
    const [jest, provino] = (
      await measureFloor(held, 'timer-bound', subjectsOf(held), options(exec, held))
    ).readings
    expect(jest?.ok).toBe(false)
    expect(provino?.ok).toBe(true)
  })

  test('refuses a subject whose own argv sets a flag the pass adds, without running it', async (t) => {
    const held = await heldTree(t)
    const { exec, seen } = playing(held, () => ({}))
    const floor = await measureFloor(
      held,
      'timer-bound',
      [
        {
          runner: 'jest',
          isolation: 'runner-default',
          command: fakeCommand(held.jest.bin, ['--ci', '--json'], '30.2.0'),
        },
      ],
      options(exec, held),
    )
    expect(seen).toEqual([])
    expect(floor.readings[0]?.ok).toBe(false)
    expect(floor.readings[0]?.problem).toMatch(
      /argv already has --json, which the floor pass sets itself/,
    )
  })
})
