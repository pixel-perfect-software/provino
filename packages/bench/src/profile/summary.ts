import type { NormalizedRun, RunEnvironment, RunRef } from '@provino/types'
import {
  type CpuFrame,
  type CpuProfile,
  sampleDurations,
  sampleTimes,
  stackOfNode,
} from './cpuprofile.ts'
import {
  type Classified,
  classifySample,
  isFileRun,
  ownedOf,
  PHASES,
  type Phase,
  type PhaseRoots,
  STRUCTURAL,
  type Structural,
} from './phases.ts'

/**
 * The runners `profile` takes.
 * @public
 */
export const PROFILE_RUNNERS = ['provino', 'provino-native', 'jest'] as const

/**
 * One of them.
 * @public
 */
export type ProfileRunner = (typeof PROFILE_RUNNERS)[number]

/**
 * Whether the runner's caches are filled first (`warm`) or deleted (`cold`).
 * @public
 */
export const PROFILE_CACHES = ['warm', 'cold'] as const

/**
 * The worker pools `profile` can ask for.
 * @public
 */
export const PROFILE_POOLS = ['forks', 'threads'] as const

/**
 * The line every summary starts with.
 * @public
 */
export const PROFILE_HEADER =
  'profiled run: the profiler slows it; compare shares, never these ms with a timed run'

/**
 * What a process was: the coordinator (a frame of the bin's `cli`), a worker (a frame of the
 * worker bootstrap), both in one process (`--pool inline`), or neither.
 * @public
 */
export type ProfileRole = 'coordinator' | 'worker' | 'inline' | 'other'

const COORDINATOR_FILE = /^(?:provino\/src\/cli\.ts|cli\.js)$/
const WORKER_FILE = /^(?:orchestrator\/src\/worker\/bootstrap\.ts|worker\/bootstrap\.js)$/

/**
 * Which process a profile is of, from the files its call tree names.
 * @public
 */
export function roleOf(profile: CpuProfile, roots: PhaseRoots | undefined): ProfileRole {
  if (roots === undefined) return 'other'
  let coordinator = false
  let worker = false
  for (const node of profile.nodes.values()) {
    const owned = ownedOf(node.frame, roots)
    if (owned === undefined) continue
    if (COORDINATOR_FILE.test(owned.where)) coordinator = true
    if (WORKER_FILE.test(owned.where)) worker = true
  }
  if (coordinator && worker) return 'inline'
  if (coordinator) return 'coordinator'
  return worker ? 'worker' : 'other'
}

/**
 * What the run's report said, as the summary needs it.
 * @public
 */
export interface RunFacts {
  readonly files: readonly {
    readonly file: string
    readonly status: string
    readonly durationMs?: number
  }[]
  readonly testsByStatus: Readonly<Record<string, number>>
  readonly success: boolean
}

/**
 * The facts of a `normalized-json` report.
 * @public
 */
export function factsOfRun(run: NormalizedRun): RunFacts {
  const testsByStatus: Record<string, number> = {}
  for (const file of run.files) {
    for (const test of file.tests)
      testsByStatus[test.status] = (testsByStatus[test.status] ?? 0) + 1
  }
  return {
    files: run.files.map((file) => ({
      file: file.file,
      status: file.status,
      ...(file.durationMs === undefined ? {} : { durationMs: file.durationMs }),
    })),
    testsByStatus,
    success: run.success,
  }
}

/**
 * What a profile is told about the run besides its profiles.
 * @public
 */
export interface ProfileMeta {
  readonly environment: RunEnvironment
  readonly ref: RunRef
  /** The suite, or `self`. */
  readonly target: string
  readonly runner: string
  /** `source`, `built` or `self`. */
  readonly bin: string
  readonly cache: 'warm' | 'cold' | 'n/a'
  readonly pool: string
  readonly intervalUs: number
  /** `undefined` for a runner with no phase rows (Jest): its summary is by package only. */
  readonly roots: PhaseRoots | undefined
  /** The repository root, to show paths relative to it. */
  readonly repoRoot: string
  /** Why the run did not pass, when it did not. */
  readonly failure: string | undefined
  readonly notes: readonly string[]
}

/**
 * One row of a phase table.
 * @public
 */
export interface PhaseRow {
  readonly phase: Phase
  readonly totalMs: number
  /** Of the group's CPU: its samples that were not idle. */
  readonly share: number | undefined
  /** `totalMs` over the files the run ran; for the workers only. */
  readonly meanMsPerFile: number | undefined
}

/**
 * One structural row: the time inside one function and what it calls.
 * @public
 */
export interface StructuralRow {
  readonly name: Structural
  readonly totalMs: number
  readonly share: number
}

/**
 * One process.
 * @public
 */
export interface ProcessSummary {
  readonly source: string
  readonly role: ProfileRole
  readonly lifetimeMs: number
  /** A worker's start to its first test file, `undefined` if it ran none. */
  readonly bootToFirstFileMs: number | undefined
  /** A worker's start after the coordinator's, `undefined` when the clocks can't be compared. */
  readonly startOffsetMs: number | undefined
}

/**
 * One function of the top table.
 * @public
 */
export interface SelfRow {
  readonly name: string
  readonly location: string
  readonly ms: number
  readonly phase: Phase | undefined
}

/**
 * Self time by package (source) or chunk (dist) or third-party package.
 * @public
 */
export interface GroupRow {
  readonly name: string
  readonly ms: number
}

/**
 * The summary of a profiled run, which `summary.json` holds.
 * @public
 */
export interface ProfileSummary {
  readonly label: 'local'
  readonly header: string
  readonly environment: RunEnvironment
  readonly ref: RunRef
  readonly target: string
  readonly runner: string
  readonly bin: string
  readonly cache: 'warm' | 'cold' | 'n/a'
  readonly pool: string
  readonly intervalUs: number
  readonly wallMs: number
  readonly failure: string | undefined
  readonly notes: readonly string[]
  readonly workers: number
  readonly files: Readonly<Record<string, number>>
  readonly tests: Readonly<Record<string, number>>
  readonly fileDuration:
    | {
        readonly medianMs: number
        readonly p90Ms: number
        readonly maxMs: number
        readonly slowest: readonly { readonly file: string; readonly durationMs: number }[]
      }
    | undefined
  /** The workers' phases (empty for a runner with no phase rows). */
  readonly workerPhases: readonly PhaseRow[]
  readonly workerStructural: readonly StructuralRow[]
  readonly coordinatorPhases: readonly PhaseRow[]
  readonly processes: readonly ProcessSummary[]
  /** Whether the processes' clocks were checked to be one clock. */
  readonly offsetsValid: boolean
  readonly offsetsNote: string | undefined
  readonly topSelf: readonly SelfRow[]
  readonly byGroup: readonly GroupRow[]
}

const TOP_SELF = 25
const TOP_GROUPS = 15

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))
  return sorted[index] ?? 0
}

function fileStats(facts: RunFacts | undefined): ProfileSummary['fileDuration'] {
  const timed = (facts?.files ?? []).flatMap((file) =>
    file.durationMs === undefined ? [] : [{ file: file.file, durationMs: file.durationMs }],
  )
  if (timed.length === 0) return undefined
  const sorted = timed.map((file) => file.durationMs).sort((a, b) => a - b)
  const median =
    sorted.length % 2 === 1
      ? (sorted[(sorted.length - 1) / 2] ?? 0)
      : ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2
  return {
    medianMs: median,
    p90Ms: quantile(sorted, 0.9),
    maxMs: sorted.at(-1) ?? 0,
    slowest: timed.toSorted((a, b) => b.durationMs - a.durationMs).slice(0, 5),
  }
}

function countBy(values: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

/** Where a frame is, for the tables: relative to the repository when it is inside it. */
function locationOf(frame: CpuFrame, repoRoot: string): string {
  let path = frame.url
  if (path.startsWith('file://')) path = decodeURIComponent(path.slice('file://'.length))
  const prefix = repoRoot.endsWith('/') ? repoRoot : `${repoRoot}/`
  if (path.startsWith(prefix)) path = path.slice(prefix.length)
  return path === '' ? '(native)' : `${path}:${frame.lineNumber + 1}`
}

/** The package, chunk or third-party package a frame belongs to, for the by-group table. */
function groupOf(frame: CpuFrame, repoRoot: string): string {
  if (frame.functionName.startsWith('(') && frame.url === '') return frame.functionName
  if (frame.url === '') return '(native)'
  if (frame.url.startsWith('node:')) return 'node:internal'
  const path = frame.url.startsWith('file://') ? decodeURIComponent(frame.url.slice(7)) : frame.url
  const modules = path.lastIndexOf('/node_modules/')
  if (modules >= 0) {
    const rest = path.slice(modules + '/node_modules/'.length).split('/')
    const scoped = rest[0]?.startsWith('@') === true
    return rest.slice(0, scoped ? 2 : 1).join('/')
  }
  const prefix = repoRoot.endsWith('/') ? repoRoot : `${repoRoot}/`
  const inside = path.startsWith(prefix) ? path.slice(prefix.length) : undefined
  const match = inside === undefined ? null : /^packages\/([^/]+)\/(src|dist)\//.exec(inside)
  if (match?.[1] !== undefined) return `packages/${match[1]}`
  return 'user code'
}

interface Totals {
  readonly phases: Map<Phase, number>
  readonly structural: Map<Structural, number>
  cpuMs: number
}

function emptyTotals(): Totals {
  return { phases: new Map(), structural: new Map(), cpuMs: 0 }
}

function phaseRows(totals: Totals, files: number | undefined): readonly PhaseRow[] {
  return PHASES.flatMap((phase) => {
    const totalMs = totals.phases.get(phase) ?? 0
    if (totalMs === 0) return []
    return [
      {
        phase,
        totalMs,
        share: phase === 'idle' || totals.cpuMs === 0 ? undefined : totalMs / totals.cpuMs,
        meanMsPerFile: files === undefined || files === 0 ? undefined : totalMs / files,
      },
    ]
  })
}

/**
 * Sorts every profile's samples into phases and totals them. A worker's start is the time from its
 * first sample to its first sample with a test file running (`runFile` on the stack); those samples
 * count to `worker-start` and nowhere else. Pure: the same profiles, report and meta give the
 * same summary.
 * @public
 */
export function summarizeProfiles(
  profiles: readonly CpuProfile[],
  facts: RunFacts | undefined,
  wallMs: number,
  meta: ProfileMeta,
): ProfileSummary {
  const { roots, repoRoot } = meta
  const roles = profiles.map((profile) => roleOf(profile, roots))
  const workerTotals = emptyTotals()
  const coordinatorTotals = emptyTotals()
  // A profile that is neither is listed in `processes` and kept out of both totals.
  const otherTotals = emptyTotals()
  const selfByKey = new Map<string, { frame: CpuFrame; phase: Phase | undefined; ms: number }>()
  const groups = new Map<string, number>()
  const processes: ProcessSummary[] = []

  const coordinator = profiles.find((_profile, index) => roles[index] === 'coordinator')
  const workerSpans = profiles.filter(
    (_profile, index) => roles[index] === 'worker' || roles[index] === 'inline',
  )
  let offsetsNote: string | undefined
  let offsetsValid = false
  if (roots === undefined) {
    offsetsNote = 'no phase rows for this runner, so the processes are not compared'
  } else if (coordinator === undefined) {
    offsetsNote = 'no coordinator profile, so there is nothing to place the workers against'
  } else if (
    workerSpans.every(
      (w) => w.startTime >= coordinator.startTime && w.endTime <= coordinator.endTime,
    )
  ) {
    offsetsValid = true
  } else {
    offsetsNote =
      'a worker lies outside the coordinator span, so the profiles do not share a clock and start offsets are dropped'
  }

  profiles.forEach((profile, index) => {
    const role = roles[index] ?? 'other'
    const durations = sampleDurations(profile)
    const times = sampleTimes(profile)
    const isWorker = role === 'worker' || role === 'inline'
    const totals =
      role === 'coordinator' ? coordinatorTotals : isWorker ? workerTotals : otherTotals
    const stacks = new Map<number, readonly CpuFrame[]>()
    const stackOf = (id: number): readonly CpuFrame[] => {
      let stack = stacks.get(id)
      if (stack === undefined) {
        stack = stackOfNode(profile, id)
        stacks.set(id, stack)
      }
      return stack
    }
    // The worker's start ends at its first sample with a file running.
    let startEnd: number | undefined
    if (roots !== undefined && (role === 'worker' || role === 'inline')) {
      const runs = new Map<number, boolean>()
      for (let sample = 0; sample < profile.samples.length; sample++) {
        const id = profile.samples[sample] ?? 0
        let running = runs.get(id)
        if (running === undefined) {
          running = stackOf(id).some((frame) => isFileRun(frame, roots))
          runs.set(id, running)
        }
        if (running) {
          startEnd = times[sample]
          break
        }
      }
    }
    const classified = new Map<string, Classified>()
    for (let sample = 0; sample < profile.samples.length; sample++) {
      const id = profile.samples[sample] ?? 0
      const ms = (durations[sample] ?? 0) / 1000
      const frame = stackOf(id)[0]
      if (frame === undefined) continue
      let phase: Phase | undefined
      if (roots !== undefined) {
        const inStartWindow =
          startEnd === undefined
            ? role === 'worker' || role === 'inline'
            : (role === 'worker' || role === 'inline') && (times[sample] ?? 0) < startEnd
        const key = `${id}:${inStartWindow}`
        let result = classified.get(key)
        if (result === undefined) {
          result = classifySample(stackOf(id), roots, { inStartWindow, worker: role === 'worker' })
          classified.set(key, result)
        }
        phase = result.phase
        totals.phases.set(phase, (totals.phases.get(phase) ?? 0) + ms)
        for (const name of result.structural) {
          totals.structural.set(name, (totals.structural.get(name) ?? 0) + ms)
        }
        if (phase !== 'idle') totals.cpuMs += ms
      }
      // Idle is a row of its own; it is no function and no package, whatever the runner.
      if (frame.functionName === '(idle)') continue
      const group = groupOf(frame, repoRoot)
      groups.set(group, (groups.get(group) ?? 0) + ms)
      const key = `${frame.functionName}|${frame.url}|${frame.lineNumber}|${phase ?? ''}`
      const entry = selfByKey.get(key)
      if (entry === undefined) selfByKey.set(key, { frame, phase, ms })
      else entry.ms += ms
    }
    processes.push({
      source: profile.source,
      role,
      lifetimeMs: (profile.endTime - profile.startTime) / 1000,
      bootToFirstFileMs: startEnd === undefined ? undefined : (startEnd - profile.startTime) / 1000,
      startOffsetMs:
        offsetsValid && coordinator !== undefined && (role === 'worker' || role === 'inline')
          ? (profile.startTime - coordinator.startTime) / 1000
          : undefined,
    })
  })

  const files = facts?.files ?? []
  const filesRun = files.length
  const topSelf = [...selfByKey.values()]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, TOP_SELF)
    .map(({ frame, phase, ms }) => ({
      name: frame.functionName === '' ? '(anonymous)' : frame.functionName,
      location: locationOf(frame, repoRoot),
      ms,
      phase,
    }))
  const structural = STRUCTURAL.flatMap((name) => {
    const totalMs = workerTotals.structural.get(name) ?? 0
    return totalMs === 0
      ? []
      : [{ name, totalMs, share: workerTotals.cpuMs === 0 ? 0 : totalMs / workerTotals.cpuMs }]
  })
  return {
    label: 'local',
    header: PROFILE_HEADER,
    environment: meta.environment,
    ref: meta.ref,
    target: meta.target,
    runner: meta.runner,
    bin: meta.bin,
    cache: meta.cache,
    pool: meta.pool,
    intervalUs: meta.intervalUs,
    wallMs,
    failure: meta.failure,
    notes: meta.notes,
    workers: roles.filter((role) => role === 'worker' || role === 'inline').length,
    files: countBy(files.map((file) => file.status)),
    tests: facts?.testsByStatus ?? {},
    fileDuration: fileStats(facts),
    workerPhases: phaseRows(workerTotals, filesRun),
    workerStructural: structural,
    coordinatorPhases: phaseRows(coordinatorTotals, undefined),
    processes,
    offsetsValid,
    offsetsNote,
    topSelf,
    byGroup: [...groups.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_GROUPS)
      .map(([name, ms]) => ({ name, ms })),
  }
}

function ms(value: number): string {
  return `${value.toFixed(1)} ms`
}

function percent(share: number | undefined): string {
  if (share === undefined) return ''
  return `${(share * 100).toFixed(1)}%`
}

function counts(record: Readonly<Record<string, number>>): string {
  const entries = Object.entries(record)
  return entries.length === 0 ? 'none' : entries.map(([key, count]) => `${count} ${key}`).join(', ')
}

/**
 * The summary as the lines `summary.txt` holds and the command prints.
 * @public
 */
export function formatProfileSummary(summary: ProfileSummary): readonly string[] {
  const lines: string[] = [summary.header, '']
  const { environment, ref } = summary
  lines.push(
    `label: ${summary.label}; node ${environment.node}; ${environment.cpuModel}, ${environment.cpuCount} cores; commit ${ref.sha.slice(0, 7)}${ref.dirty ? ' (dirty)' : ''}`,
    `target ${summary.target}, runner ${summary.runner}, bin ${summary.bin}, cache ${summary.cache}, pool ${summary.pool}, interval ${summary.intervalUs} us, ${summary.workers} worker profiles`,
    `run: ${ms(summary.wallMs)} wall${summary.failure === undefined ? '' : `; FAILED: ${summary.failure}`}`,
    `files: ${counts(summary.files)}`,
    `tests: ${counts(summary.tests)}`,
  )
  const duration = summary.fileDuration
  if (duration !== undefined) {
    lines.push(
      `file durations: median ${ms(duration.medianMs)}, p90 ${ms(duration.p90Ms)}, max ${ms(duration.maxMs)}`,
    )
    for (const slow of duration.slowest) lines.push(`  ${ms(slow.durationMs)}  ${slow.file}`)
  }
  for (const note of summary.notes) lines.push(`note: ${note}`)
  const table = (title: string, rows: readonly PhaseRow[]): void => {
    if (rows.length === 0) return
    lines.push('', title, '  phase               total        share   mean/file')
    for (const row of rows) {
      const mean = row.meanMsPerFile === undefined ? '' : ms(row.meanMsPerFile)
      lines.push(
        `  ${row.phase.padEnd(18)} ${ms(row.totalMs).padStart(12)} ${percent(row.share).padStart(8)}  ${mean.padStart(10)}`,
      )
    }
  }
  table('worker phases (share of worker CPU, idle left out)', summary.workerPhases)
  if (summary.workerStructural.length > 0) {
    lines.push('', 'structural rows (inside the phases above, not extra)')
    for (const row of summary.workerStructural) {
      lines.push(
        `  ${row.name.padEnd(18)} ${ms(row.totalMs).padStart(12)} ${percent(row.share).padStart(8)}`,
      )
    }
  }
  table('coordinator phases', summary.coordinatorPhases)
  lines.push('', 'processes')
  for (const process of summary.processes) {
    const boot =
      process.bootToFirstFileMs === undefined
        ? ''
        : `, boot to first file ${ms(process.bootToFirstFileMs)}`
    const offset =
      process.startOffsetMs === undefined
        ? ''
        : `, starts ${ms(process.startOffsetMs)} after the coordinator`
    const left =
      process.role === 'other' && summary.workerPhases.length + summary.coordinatorPhases.length > 0
        ? ', left out of the phase totals'
        : ''
    lines.push(
      `  ${process.role.padEnd(11)} lifetime ${ms(process.lifetimeMs)}${boot}${offset}${left}`,
    )
  }
  if (summary.offsetsNote !== undefined)
    lines.push(`  start offsets dropped: ${summary.offsetsNote}`)
  lines.push('', `top ${summary.topSelf.length} functions by self time`)
  for (const row of summary.topSelf) {
    lines.push(
      `  ${ms(row.ms).padStart(12)}  ${row.name} ${row.location}${row.phase === undefined ? '' : ` [${row.phase}]`}`,
    )
  }
  lines.push('', 'self time by package, chunk or module')
  for (const row of summary.byGroup) lines.push(`  ${ms(row.ms).padStart(12)}  ${row.name}`)
  return lines
}
