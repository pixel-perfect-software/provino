// The floor pass of a corpus suite: one untimed, in-band run of each subject in the held tree with
// the probe preloaded, and the readings its events and Jest-format report give. It runs through the
// same `ExecProcess` seam as the timed runs and never throws: a run that fails is a reading with a
// `problem`, which leaves the suite D5's bars.

import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { delimiter, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseJestJson } from '@provino/harness'
import type { HeldCommand, HeldTree } from '@provino/harness/corpus'
import type {
  BenchExpectedExit,
  BenchFloor,
  BenchFloorReading,
  IsolationMode,
} from '@provino/types'
import { type ExecProcess, type ExecRequest, TIMEOUT_EXIT_CODE } from '../exec.ts'
import { checkAddedFlags } from '../held-flags.ts'
import { errorMessage } from '../internal/guards.ts'
import { passed } from '../run-bench.ts'
import { attributeFloor, type FileWindow, type FloorNumbers } from './attribute.ts'
import type { FloorEvent } from './probe.ts'

/**
 * One runner the floor pass measures.
 * @internal
 */
export interface FloorSubject {
  readonly runner: string
  readonly isolation: IsolationMode
  readonly command: HeldCommand
  /** What a run may match instead of exiting 0 (a corpus suite's Provino). */
  readonly expectedExit?: BenchExpectedExit | undefined
}

/**
 * What `measureFloor` takes.
 * @internal
 */
export interface FloorOptions {
  readonly exec: ExecProcess
  /** The same request a timed run in the held tree makes, for `argv`. */
  readonly request: (
    argv: readonly string[],
  ) => Pick<ExecRequest, 'argv' | 'cwd' | 'env' | 'envOnly' | 'onGroup'>
  readonly timeoutMs: number
  readonly log: (line: string) => void
  /** The divisor of the work bound. Default: the cores this process may use. */
  readonly slots?: number
}

const NO_NUMBERS: FloorNumbers = {
  files: 0,
  floorMs: 0,
  criticalPathMs: 0,
  workMs: 0,
  timersMs: 0,
  childrenMs: 0,
  droppedEvents: 0,
}

function parseEvents(text: string): FloorEvent[] {
  const events: FloorEvent[] = []
  for (const line of text.split('\n')) {
    if (line === '') continue
    const value: unknown = JSON.parse(line)
    if (typeof value !== 'object' || value === null) continue
    const { k, s, e } = value as Record<string, unknown>
    if ((k === 't' || k === 'c') && typeof s === 'number' && typeof e === 'number') {
      events.push({ kind: k === 't' ? 'timer' : 'child', start: s, end: e })
    }
  }
  return events
}

// A reading's name for a runner id in a path.
const safe = (runner: string): string => runner.replace(/[^A-Za-z0-9._-]/g, '_')

// A path relative to whichever spelling of the tree's root (as given, or its real path) it is under.
function relativeTo(roots: readonly string[], path: string): string {
  const root = roots.find((candidate) => path === candidate || path.startsWith(`${candidate}/`))
  return relative(root ?? roots[0] ?? '', path)
}

async function readNumbers(
  roots: readonly string[],
  dir: string,
  report: string,
  slots: number,
): Promise<FloorNumbers> {
  const events = parseEvents(await readFile(join(dir, 'events.jsonl'), 'utf8'))
  const results = parseJestJson(await readFile(report, 'utf8'), 'the floor run report')
  const windows: FileWindow[] = results.testResults.map((file) => ({
    file: relativeTo(roots, file.name),
    start: file.startTime,
    end: file.endTime,
  }))
  return attributeFloor(events, windows, slots)
}

async function measureOne(
  held: HeldTree,
  subject: FloorSubject,
  options: FloorOptions,
  probe: string,
  slots: number,
): Promise<BenchFloorReading> {
  const { runner, isolation, command } = subject
  const identity = { runner, version: command.version, isolation }
  const fail = (problem: string): BenchFloorReading => ({
    ...identity,
    ok: false,
    problem,
    ...NO_NUMBERS,
  })
  const dir = join(held.runDir, 'floor', safe(runner))
  try {
    checkAddedFlags(command, held.subject, 'the floor pass')
    await mkdir(dir, { recursive: true })
    const report = join(dir, 'report.json')
    const argv = command.argvWith({
      nodeArgs: [`--import=${pathToFileURL(probe).href}`, ...command.nodeArgs],
      args: [...command.args, '--runInBand', '--json', `--outputFile=${report}`],
    })
    const roots = [...new Set([held.cwd, await realpath(held.cwd).catch(() => held.cwd)])]
    const request = options.request(argv)
    const outcome = await options.exec({
      ...request,
      env: {
        ...request.env,
        PROVINO_BENCH_FLOOR_OUT: dir,
        PROVINO_BENCH_FLOOR_ROOTS: roots.join(delimiter),
      },
      timeoutMs: options.timeoutMs,
    })
    if (outcome.exitCode === TIMEOUT_EXIT_CODE) return fail('timed out')
    if (!passed(outcome, subject.expectedExit)) {
      return fail(`the in-band run exited ${outcome.exitCode}`)
    }
    return { ...identity, ok: true, ...(await readNumbers(roots, dir, report, slots)) }
  } catch (error) {
    return fail(errorMessage(error))
  }
}

/**
 * The floor of one corpus suite: each of `subjects` run once in band in the held tree with the
 * probe preloaded (untimed), its events attributed to the files of its own report. The probe and
 * every file the runs write are under the held tree's run directory, and the `floor` directory
 * there is removed afterwards. Never throws.
 * @internal
 */
export async function measureFloor(
  held: HeldTree,
  benchId: string,
  subjects: readonly FloorSubject[],
  options: FloorOptions,
): Promise<BenchFloor> {
  const slots = options.slots ?? availableParallelism()
  const root = join(held.runDir, 'floor')
  const readings: BenchFloorReading[] = []
  try {
    await mkdir(root, { recursive: true })
    const probe = join(root, 'probe.mts')
    await writeFile(probe, await readFile(new URL('./probe.ts', import.meta.url), 'utf8'))
    for (const subject of subjects) {
      options.log(`floor pass: ${subject.runner} in band, untimed`)
      const reading = await measureOne(held, subject, options, probe, slots)
      options.log(
        reading.ok
          ? `floor pass: ${subject.runner} waited ${Math.round(reading.floorMs)} ms (longest file ${Math.round(reading.criticalPathMs)} ms, all files ${Math.round(reading.workMs)} ms over ${slots} slots)`
          : `floor pass: ${subject.runner} has no reading: ${reading.problem}`,
      )
      readings.push(reading)
    }
  } catch (error) {
    // The probe could not be written: every subject without a reading has none for this reason.
    const problem = errorMessage(error)
    for (const { runner, isolation, command } of subjects.slice(readings.length)) {
      readings.push({
        runner,
        version: command.version,
        isolation,
        ok: false,
        problem,
        ...NO_NUMBERS,
      })
    }
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
  }
  return { benchId, method: 'real-timers-and-children-in-band', slots, readings }
}
