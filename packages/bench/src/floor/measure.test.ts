import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, test } from 'provino'
import { heldRequest } from '../corpus-suite.ts'
import type { ExecOutcome, ExecProcess, ExecRequest } from '../exec.ts'
import {
  fakeCommand,
  fakeCorpusHost,
  jestReport,
  outputFileOf,
  PROBE_HEADER,
} from '../internal/fake-corpus.ts'
import { scratch } from '../internal/test-helpers.ts'
import { type FloorSubject, measureFloor } from './measure.ts'

const SUMMARY = 'Tests:       1 failed, 99 passed, 100 total'

async function heldTree(t: Parameters<typeof scratch>[0]) {
  const dir = await scratch(t, 'floor-measure-')
  const host = fakeCorpusHost(dir)
  const { repo, subject } = await host.subject('timer-bound')
  const held = await host.hold(repo, subject, await host.prepareCandidate())
  await mkdir(held.cwd, { recursive: true })
  return held
}

const flag = (argv: readonly string[], name: string): string | undefined =>
  argv.find((arg) => arg.startsWith(name))?.slice(name.length)

// A window every event of these tests falls in, unless a test gives its own files.
const FILE = { name: '/nowhere/src/a.test.ts', start: 1000, end: 2000 }

interface Seen {
  readonly request: ExecRequest
  readonly probeExists: boolean
  readonly probeText: string
}

// An exec that plays a runner: it writes the probe's events and the report into the directories
// the request names, as the preload and the runner would.
function playing(
  script: (request: ExecRequest) => {
    readonly exitCode?: number
    readonly outputTail?: string
    /** The probe's event lines after its header; `null`: it wrote no output file. */
    readonly events?: string | null
    /** False: the file has no header line, as when the probe did not run. */
    readonly header?: boolean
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
      if (plan.events !== null) {
        const header = plan.header === false ? '' : PROBE_HEADER
        await writeFile(join(out, 'events.jsonl'), `${header}${plan.events ?? ''}`)
      }
      const path = outputFileOf(request.argv)
      if (path !== undefined && plan.noReport !== true) {
        await writeFile(path, jestReport(plan.files ?? [FILE]))
      }
    }
    return {
      exitCode: plan.exitCode ?? 0,
      wallMs: 1,
      ...(plan.outputTail === undefined ? {} : { outputTail: plan.outputTail }),
    }
  }
  return { exec, seen }
}

const options = (exec: ExecProcess, held: Awaited<ReturnType<typeof heldTree>>) => ({
  exec,
  request: (argv: readonly string[]) => heldRequest(held, argv),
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
      { k: 't', o: 1000, s: 1000, e: 1100 },
      { k: 'c', o: 1200, s: 1200, e: 1300 },
      { k: 't', o: 9000, s: 9000, e: 9100 },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n')
    const { exec, seen } = playing(() => ({ events, files }))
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
    expect(outputFileOf(first?.request.argv ?? [])).toBe(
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
    const run = async (script: Parameters<typeof playing>[0]) => {
      const { exec } = playing(script)
      return (await measureFloor(held, 'timer-bound', subjectsOf(held), options(exec, held)))
        .readings
    }
    const failed = await run(() => ({ exitCode: 2 }))
    // The first runner's failure ends the pass: the floor needs both, so the other one is not run.
    expect(failed.map((reading) => [reading.runner, reading.ok, reading.problem])).toEqual([
      ['jest', false, 'the in-band run exited 2'],
      ['provino:jest', false, 'not run: jest had no reading'],
    ])
    expect((await run(() => ({ exitCode: 124 })))[0]).toMatchObject({
      ok: false,
      problem: 'timed out',
    })
    expect((await run(() => ({ noReport: true })))[0]?.ok).toBe(false)
  })

  test('a reading that saw nothing is not ok, and says what was missing', async (t) => {
    const held = await heldTree(t)
    const inside = [{ name: join(held.cwd, 'src/a.test.ts'), start: 1000, end: 2000 }]
    const first = async (script: Parameters<typeof playing>[0]) => {
      const { exec } = playing(script)
      const [jest] = (
        await measureFloor(held, 'timer-bound', subjectsOf(held), options(exec, held))
      ).readings
      return jest
    }
    const event = (s: number, e: number) => `${JSON.stringify({ k: 't', o: s, s, e })}\n`
    const noProbe = "the probe did not load in this runner's test process"
    expect(await first(() => ({ events: null, files: inside }))).toMatchObject({
      ok: false,
      problem: noProbe,
    })
    expect(await first(() => ({ header: false, events: '', files: inside }))).toMatchObject({
      ok: false,
      problem: noProbe,
    })
    expect(await first(() => ({ events: event(1000, 1100), files: [] }))).toMatchObject({
      ok: false,
      problem: 'the report gave no file windows',
    })
    expect(await first(() => ({ events: event(9000, 9100), files: inside }))).toMatchObject({
      ok: false,
      problem: 'every event fell outside the file windows',
    })
    // A probe that loaded and saw no wait is a floor of 0, not a failure.
    expect(await first(() => ({ events: '', files: inside }))).toMatchObject({
      ok: true,
      floorMs: 0,
      droppedEvents: 0,
    })
  })

  test('on a dry run, where both subjects are one command, runs it once and reads it twice', async (t) => {
    const held = await heldTree(t)
    const { exec, seen } = playing(() => ({}))
    const floor = await measureFloor(
      held,
      'timer-bound',
      [
        { runner: 'jest', isolation: 'runner-default', command: held.jest },
        { runner: 'jest-as-provino', isolation: 'realm', command: held.jest },
      ],
      options(exec, held),
    )
    expect(seen.length).toBe(1)
    expect(
      floor.readings.map((reading) => [reading.runner, reading.isolation, reading.ok]),
    ).toEqual([
      ['jest', 'runner-default', true],
      ['jest-as-provino', 'realm', true],
    ])
  })

  test("a Provino run that matches the stored run's failures passes; Jest's must exit 0", async (t) => {
    const held = await heldTree(t)
    const { exec } = playing(() => ({ exitCode: 1, outputTail: SUMMARY }))
    const [jest, provino] = subjectsOf(held)
    const read = async (subject: FloorSubject) =>
      (await measureFloor(held, 'timer-bound', [subject], options(exec, held))).readings[0]
    expect((await read(jest as FloorSubject))?.ok).toBe(false)
    expect((await read(provino as FloorSubject))?.ok).toBe(true)
  })

  test('refuses a subject whose own argv sets a flag the pass adds, without running it', async (t) => {
    const held = await heldTree(t)
    const { exec, seen } = playing(() => ({}))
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
