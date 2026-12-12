import type { NormalizedRun, RunEnvironment, RunRef } from '@provino/types'
import { max, median, quantile } from '../stats.ts'
import {
  type CpuFrame,
  type CpuProfile,
  sampleDurations,
  sampleTimes,
  stackOfNode,
} from './cpuprofile.ts'
import { type EvaluationRule, evaluatedEntry, NO_USER_FRAME, packageInPath } from './evaluation.ts'
import type { ProfileCache } from './options.ts'
import {
  COORDINATOR_FILE,
  classifySample,
  insideOf,
  isFileRun,
  isWorkerFrame,
  ownedOf,
  PHASES,
  type Phase,
  type PhaseRoots,
  pathOf,
  STRUCTURAL,
  type Structural,
} from './phases.ts'

/**
 * The line every summary starts with.
 * @public
 */
export const PROFILE_HEADER =
  'profiled run: the profiler slows it; compare shares, never these ms with a timed run'

/**
 * What a process was: the coordinator (a frame of the bin's `cli`), a worker (a frame of the
 * worker's own files), both in one process (a run in band: an `inline` pool, or `provino jest`
 * running its files in band), or neither.
 * @public
 */
export type ProfileRole = 'coordinator' | 'worker' | 'inline' | 'other'

/**
 * Whether a role is a worker's: a worker process, or the one process of a run in band.
 * @public
 */
export function isWorkerRole(role: ProfileRole): boolean {
  return role === 'worker' || role === 'inline'
}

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
    if (owned !== undefined && COORDINATOR_FILE.test(owned.where)) coordinator = true
    // An in-band process has no bootstrap frame: it imports the worker entry itself.
    if (isWorkerFrame(node.frame, roots)) worker = true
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
  return {
    files: run.files.map((file) => ({
      file: file.file,
      status: file.status,
      ...(file.durationMs === undefined ? {} : { durationMs: file.durationMs }),
    })),
    testsByStatus: countBy(run.files.flatMap((file) => file.tests.map((test) => test.status))),
    success: run.success,
  }
}

/**
 * What names a profiled run: the same fields in the meta a profile is given and in the summary it
 * makes.
 * @public
 */
export interface ProfileIdentity {
  readonly environment: RunEnvironment
  readonly ref: RunRef
  /** The suite, or `self`. */
  readonly target: string
  readonly runner: string
  /** `source`, `built` or `self`. */
  readonly bin: string
  readonly cache: ProfileCache | 'n/a'
  readonly pool: string
  readonly intervalUs: number
}

/**
 * What a profile is told about the run besides its profiles.
 * @public
 */
export interface ProfileMeta extends ProfileIdentity {
  /** `undefined` for a runner with no phase rows (Jest): its summary is by package only. */
  readonly roots: PhaseRoots | undefined
  /** How module evaluation is read (`evaluationRuleFor`), chosen with `roots`; none when `undefined`. */
  readonly evaluation: EvaluationRule | undefined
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
  /** `totalMs` over the files the run ran, when the report says how many. */
  readonly meanMsPerFile?: number
}

/**
 * The time spent evaluating modules, and by package: the package whose code the runner entered,
 * so a module's `require` of another (which goes back through the runner) counts to the one
 * required, not to the one requiring it.
 * @public
 */
export interface EvaluationSummary {
  readonly rule: EvaluationRule
  readonly totalMs: number
  /** The share's denominator for both rules: every process's CPU, idle left out. */
  readonly cpuMs: number
  /** `totalMs` over `cpuMs`. */
  readonly share: number | undefined
  readonly meanMsPerFile: number | undefined
  /**
   * By `node_modules` package, `user code`, or `NO_USER_FRAME` when only the runner's, Node's and
   * V8's code is on the sample's stack.
   */
  readonly byPackage: readonly GroupRow[]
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
export interface ProfileSummary extends ProfileIdentity {
  readonly label: 'local'
  readonly header: string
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
  /** Absent for a runner neither rule reads (`EvaluationRule`). */
  readonly evaluation?: EvaluationSummary
}

const TOP_SELF = 25
const TOP_GROUPS = 15
const TOP_EVALUATED = 25

/** The evaluation's part of one profile; `cpuMs` is the profile's CPU, idle left out. */
interface EvaluationDigest {
  readonly rule: EvaluationRule
  ms: number
  cpuMs: number
  readonly byPackage: Map<string, number>
}

function fileStats(facts: RunFacts | undefined): ProfileSummary['fileDuration'] {
  const timed = (facts?.files ?? []).flatMap((file) =>
    file.durationMs === undefined ? [] : [{ file: file.file, durationMs: file.durationMs }],
  )
  if (timed.length === 0) return undefined
  const durations = timed.map((file) => file.durationMs)
  return {
    medianMs: median(durations),
    p90Ms: quantile(durations, 0.9),
    maxMs: max(durations),
    slowest: timed.toSorted((a, b) => b.durationMs - a.durationMs).slice(0, 5),
  }
}

function tally<K>(map: Map<K, number>, key: K, n: number): void {
  map.set(key, (map.get(key) ?? 0) + n)
}

function countBy(values: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

/** Where a frame is, for the tables: relative to the repository when it is inside it. */
function locationOf(frame: CpuFrame, repoRoot: string): string {
  if (frame.url === '') return '(native)'
  const path = pathOf(frame.url) ?? frame.url
  return `${insideOf(path, repoRoot) ?? path}:${frame.lineNumber + 1}`
}

const PACKAGE_FILE = /^packages\/([^/]+)\/(?:src|dist)\//

/** The package, chunk or third-party package a frame belongs to, for the by-group table. */
function groupOf(frame: CpuFrame, repoRoot: string): string {
  if (frame.functionName.startsWith('(') && frame.url === '') return frame.functionName
  if (frame.url === '') return '(native)'
  if (frame.url.startsWith('node:')) return 'node:internal'
  const path = pathOf(frame.url) ?? frame.url
  const name = packageInPath(path)
  if (name !== undefined) return name
  const inside = insideOf(path, repoRoot)
  const match = inside === undefined ? null : PACKAGE_FILE.exec(inside)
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

/** Time per call-tree node: a typed array by node id when the ids are dense, a map otherwise. */
interface NodeMs {
  add(id: number, ms: number): void
  /** The nodes with time, in id order for the array and in first-seen order for the map. */
  each(visit: (id: number, ms: number) => void): void
}

function nodeMs(profile: CpuProfile): NodeMs {
  let top = 0
  let dense = true
  for (const id of profile.nodes.keys()) {
    if (!Number.isInteger(id) || id < 0) {
      dense = false
      break
    }
    if (id > top) top = id
  }
  if (dense && top <= profile.nodes.size * 4 + 1024) {
    const totals = new Float64Array(top + 1)
    return {
      add: (id, ms) => {
        totals[id] = (totals[id] ?? 0) + ms
      },
      each: (visit) => {
        for (let id = 0; id < totals.length; id++) {
          const ms = totals[id] ?? 0
          if (ms > 0) visit(id, ms)
        }
      },
    }
  }
  const totals = new Map<number, number>()
  return {
    add: (id, ms) => tally(totals, id, ms),
    each: (visit) => {
      for (const [id, ms] of totals) if (ms > 0) visit(id, ms)
    },
  }
}

/**
 * The time (V8's microseconds) of the first sample with a frame `matches` on its stack, or
 * `undefined` when no sample has one.
 */
function firstSampleUnder(
  profile: CpuProfile,
  times: Float64Array,
  matches: (frame: CpuFrame) => boolean,
): number | undefined {
  // Whether a node has a matching frame on its stack, read up the parents once per node.
  const running = new Map<number, boolean>()
  const underFile = (id: number): boolean => {
    const path: number[] = []
    let result = false
    for (let next: number | undefined = id; next !== undefined; ) {
      const known = running.get(next)
      if (known !== undefined) {
        result = known
        break
      }
      const node = profile.nodes.get(next)
      if (node === undefined) break
      path.push(next)
      if (matches(node.frame)) {
        result = true
        break
      }
      next = node.parent
    }
    for (const seen of path) running.set(seen, result)
    return result
  }
  let previous: number | undefined
  for (let sample = 0; sample < profile.samples.length; sample++) {
    const id = profile.samples[sample]
    if (id === undefined || id === previous) continue
    previous = id
    if (underFile(id)) return times[sample]
  }
  return undefined
}

interface SelfEntry {
  readonly frame: CpuFrame
  readonly phase: Phase | undefined
  ms: number
}

/**
 * What one profile adds to a summary: its process, its phase and structural totals (for a
 * coordinator or a worker only), self time by package, and self time by function. A profile is
 * digested and dropped, so a run's profiles are never all in memory at once.
 * @public
 */
export interface ProfileDigest {
  readonly source: string
  readonly role: ProfileRole
  /** The module evaluation it saw, when a rule reads this runner. */
  readonly evaluation: EvaluationDigest | undefined
  /** V8's microseconds. */
  readonly startTime: number
  readonly endTime: number
  /** When the worker started (V8's microseconds): a worker's first sample, an in-band process's worker's. */
  readonly workerStartTime: number | undefined
  /** A worker's start to its first test file, `undefined` if it ran none. */
  readonly bootToFirstFileMs: number | undefined
  /** The totals of the process's role: an in-band process's from its worker's start on. */
  readonly totals: Totals
  /** An in-band process's samples before its worker started: the coordinator's start. */
  readonly coordinatorStart: Totals | undefined
  readonly groups: ReadonlyMap<string, number>
  readonly self: ReadonlyMap<string, SelfEntry>
}

/**
 * Sorts one profile's samples into phases and totals them. A worker's start is the time from its
 * first sample to its first sample with a test file running (`runFile` on the stack); those
 * samples count to `worker-start` and nowhere else. An in-band process is the coordinator until its
 * worker starts (its first sample with a frame of the worker's own files): those samples are the
 * coordinator's, read as a coordinator's are. The worker graph's cold import (the entry's static
 * dependencies, which Node evaluates with no worker frame on the stack, such as the loading chunk
 * with the Oxc natives) falls before that sample, so an in-band profile counts it to the
 * coordinator, in whatever phase it lands in, where a forked worker counts it to `worker-start`.
 * An in-band `worker-start` and boot-to-first-file therefore leave it out: compare an in-band
 * profile with an in-band one. A profile that is neither a coordinator nor a
 * worker is kept out of the phase totals. Time is summed per call-tree node first, and each node
 * is classified once.
 * @public
 */
export function digestProfile(
  profile: CpuProfile,
  context: Pick<ProfileMeta, 'roots' | 'repoRoot' | 'evaluation'>,
): ProfileDigest {
  const { roots, repoRoot, evaluation: rule } = context
  const role = roleOf(profile, roots)
  const worker = isWorkerRole(role)
  const times = sampleTimes(profile)
  const durations = sampleDurations(profile, times)
  // A worker's first test file: its first sample with the worker's `runFile` on the stack.
  const startEnd =
    roots !== undefined && worker
      ? firstSampleUnder(profile, times, (frame) => isFileRun(frame, roots))
      : undefined
  // When the worker started: a forked worker's first sample; an in-band process's first sample
  // with a frame of the worker's own files.
  const workerStart =
    roots !== undefined && role === 'inline'
      ? firstSampleUnder(profile, times, (frame) => isWorkerFrame(frame, roots))
      : worker
        ? profile.startTime
        : undefined
  // The worker's start ends at its first sample with a file running; a worker that ran none is all
  // start. An in-band process's samples before its worker started are the coordinator's.
  const beforeWorker = role === 'inline' ? nodeMs(profile) : undefined
  const inWindow = nodeMs(profile)
  const afterWindow = nodeMs(profile)
  for (let sample = 0; sample < profile.samples.length; sample++) {
    const id = profile.samples[sample] ?? 0
    const ms = (durations[sample] ?? 0) / 1000
    const time = times[sample] ?? 0
    if (beforeWorker !== undefined && workerStart !== undefined && time < workerStart) {
      beforeWorker.add(id, ms)
      continue
    }
    const starting = worker && (startEnd === undefined || time < startEnd)
    ;(starting ? inWindow : afterWindow).add(id, ms)
  }

  const totals = emptyTotals()
  const coordinatorStart = role === 'inline' ? emptyTotals() : undefined
  const counted = role === 'coordinator' || worker
  const evaluation: EvaluationDigest | undefined =
    rule === undefined ? undefined : { rule, ms: 0, cpuMs: 0, byPackage: new Map() }
  const groups = new Map<string, number>()
  const self = new Map<string, SelfEntry>()
  const sort = (part: 'coordinator' | 'start' | 'files') => (id: number, ms: number) => {
    const stack = stackOfNode(profile, id)
    const frame = stack[0]
    if (frame === undefined) return
    const asWorker = worker && part !== 'coordinator'
    const into = part === 'coordinator' ? coordinatorStart : totals
    let phase: Phase | undefined
    if (roots !== undefined) {
      const result = classifySample(stack, roots, {
        inStartWindow: part === 'start',
        worker: role === 'worker',
      })
      phase = result.phase
      if (counted && into !== undefined) {
        tally(into.phases, phase, ms)
        for (const name of result.structural) tally(into.structural, name, ms)
        if (phase !== 'idle') into.cpuMs += ms
      }
    }
    // Idle is a row of its own; it is no function and no package, whatever the runner.
    if (frame.functionName === '(idle)') return
    if (evaluation !== undefined) {
      // One denominator for both rules: every process's CPU, idle left out.
      evaluation.cpuMs += ms
      const evaluated = evaluatedEntry(evaluation.rule, { stack, phase, worker: asWorker }, roots)
      if (evaluated !== undefined) {
        evaluation.ms += ms
        const { entry } = evaluated
        tally(
          evaluation.byPackage,
          entry === undefined ? NO_USER_FRAME : groupOf(entry, repoRoot),
          ms,
        )
      }
    }
    tally(groups, groupOf(frame, repoRoot), ms)
    const key = `${frame.functionName}|${frame.url}|${frame.lineNumber}|${phase ?? ''}`
    const entry = self.get(key)
    if (entry === undefined) self.set(key, { frame, phase, ms })
    else entry.ms += ms
  }
  beforeWorker?.each(sort('coordinator'))
  inWindow.each(sort('start'))
  afterWindow.each(sort('files'))
  return {
    source: profile.source,
    role,
    evaluation,
    startTime: profile.startTime,
    endTime: profile.endTime,
    workerStartTime: workerStart,
    bootToFirstFileMs:
      startEnd === undefined ? undefined : (startEnd - (workerStart ?? profile.startTime)) / 1000,
    totals,
    coordinatorStart,
    groups,
    self,
  }
}

/**
 * Puts the digests of a run's profiles, its report and its meta together. Pure: the same digests,
 * report and meta give the same summary.
 * @public
 */
export function mergeDigests(
  digests: readonly ProfileDigest[],
  facts: RunFacts | undefined,
  wallMs: number,
  meta: ProfileMeta,
): ProfileSummary {
  const { roots, repoRoot } = meta
  const workerTotals = emptyTotals()
  const coordinatorTotals = emptyTotals()
  const groups = new Map<string, number>()
  const self = new Map<string, SelfEntry>()
  let evaluation: EvaluationDigest | undefined
  const coordinator = digests.find((digest) => digest.role === 'coordinator')
  const workerSpans = digests.filter((digest) => isWorkerRole(digest.role))
  // A run in band is one process: its worker's start is placed against the process's own.
  const inBand =
    coordinator === undefined &&
    workerSpans.length > 0 &&
    workerSpans.every((digest) => digest.role === 'inline')
  let offsetsNote: string | undefined
  let offsetsValid = false
  if (roots === undefined) {
    offsetsNote = 'no phase rows for this runner, so the processes are not compared'
  } else if (inBand) {
    offsetsValid = true
  } else if (coordinator === undefined) {
    offsetsNote = 'no coordinator profile, so there is nothing to place the workers against'
  } else if (
    workerSpans.every(
      (worker) =>
        worker.startTime >= coordinator.startTime && worker.endTime <= coordinator.endTime,
    )
  ) {
    offsetsValid = true
  } else {
    offsetsNote =
      'a worker lies outside the coordinator span, so the profiles do not share a clock and start offsets are dropped'
  }

  for (const digest of digests) {
    // A profile that is neither is listed in `processes` and kept out of both totals.
    const into =
      digest.role === 'coordinator'
        ? coordinatorTotals
        : isWorkerRole(digest.role)
          ? workerTotals
          : undefined
    if (into !== undefined) {
      for (const [phase, total] of digest.totals.phases) tally(into.phases, phase, total)
      for (const [name, total] of digest.totals.structural) tally(into.structural, name, total)
      into.cpuMs += digest.totals.cpuMs
    }
    const start = digest.coordinatorStart
    if (start !== undefined) {
      for (const [phase, total] of start.phases) tally(coordinatorTotals.phases, phase, total)
      for (const [name, total] of start.structural) tally(coordinatorTotals.structural, name, total)
      coordinatorTotals.cpuMs += start.cpuMs
    }
    for (const [name, total] of digest.groups) tally(groups, name, total)
    if (digest.evaluation !== undefined) {
      evaluation ??= { rule: digest.evaluation.rule, ms: 0, cpuMs: 0, byPackage: new Map() }
      evaluation.ms += digest.evaluation.ms
      evaluation.cpuMs += digest.evaluation.cpuMs
      for (const [name, total] of digest.evaluation.byPackage)
        tally(evaluation.byPackage, name, total)
    }
    for (const [key, entry] of digest.self) {
      const known = self.get(key)
      if (known === undefined) self.set(key, { ...entry })
      else known.ms += entry.ms
    }
  }

  // Where a process's worker started: an in-band process's own, a forked worker's against the coordinator's.
  const startOffsetOf = (digest: ProfileDigest): number | undefined => {
    if (inBand) {
      return digest.workerStartTime === undefined
        ? undefined
        : (digest.workerStartTime - digest.startTime) / 1000
    }
    return coordinator !== undefined && isWorkerRole(digest.role)
      ? (digest.startTime - coordinator.startTime) / 1000
      : undefined
  }
  const processes = digests.map(
    (digest): ProcessSummary => ({
      source: digest.source,
      role: digest.role,
      lifetimeMs: (digest.endTime - digest.startTime) / 1000,
      bootToFirstFileMs: digest.bootToFirstFileMs,
      startOffsetMs: offsetsValid ? startOffsetOf(digest) : undefined,
    }),
  )
  const files = facts?.files ?? []
  const topSelf = [...self.values()]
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
      : [
          {
            name,
            totalMs,
            share: workerTotals.cpuMs === 0 ? 0 : totalMs / workerTotals.cpuMs,
            ...(files.length === 0 ? {} : { meanMsPerFile: totalMs / files.length }),
          },
        ]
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
    workers: workerSpans.length,
    files: countBy(files.map((file) => file.status)),
    tests: facts?.testsByStatus ?? {},
    fileDuration: fileStats(facts),
    workerPhases: phaseRows(workerTotals, files.length),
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
    ...(evaluation === undefined
      ? {}
      : {
          evaluation: {
            rule: evaluation.rule,
            totalMs: evaluation.ms,
            cpuMs: evaluation.cpuMs,
            share: evaluation.cpuMs === 0 ? undefined : evaluation.ms / evaluation.cpuMs,
            meanMsPerFile: files.length === 0 ? undefined : evaluation.ms / files.length,
            byPackage: [...evaluation.byPackage.entries()]
              .sort((a, b) => b[1] - a[1])
              .slice(0, TOP_EVALUATED)
              .map(([name, ms]) => ({ name, ms })),
          },
        }),
  }
}

/**
 * Digests every profile and merges them: `digestProfile` then `mergeDigests`, for a caller that
 * has the profiles in hand (the command digests one at a time).
 * @public
 */
export function summarizeProfiles(
  profiles: readonly CpuProfile[],
  facts: RunFacts | undefined,
  wallMs: number,
  meta: ProfileMeta,
): ProfileSummary {
  return mergeDigests(
    profiles.map((profile) => digestProfile(profile, meta)),
    facts,
    wallMs,
    meta,
  )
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
      const mean = row.meanMsPerFile === undefined ? '' : ms(row.meanMsPerFile)
      lines.push(
        `  ${row.name.padEnd(20)} ${ms(row.totalMs).padStart(12)} ${percent(row.share).padStart(8)}  ${mean.padStart(10)}`,
      )
    }
  }
  const { evaluation } = summary
  if (evaluation !== undefined) {
    const rule =
      evaluation.rule === 'runner-phases'
        ? 'the module-evaluate phase, in the workers'
        : "what jest-runtime runs innermost of Jest's packages"
    const per =
      evaluation.meanMsPerFile === undefined ? '' : `, ${ms(evaluation.meanMsPerFile)} a test file`
    const share =
      evaluation.share === undefined
        ? ''
        : `, ${percent(evaluation.share)} of ${ms(evaluation.cpuMs)} CPU in every process (idle left out)`
    lines.push(
      '',
      `module evaluation (${rule}): ${ms(evaluation.totalMs)}${share}${per}`,
      `  by package: where the runner entered its code (a require inside it counts to the package required; ${NO_USER_FRAME}: only the runner's, Node's and V8's code)`,
    )
    for (const row of evaluation.byPackage) {
      const part = evaluation.totalMs === 0 ? undefined : row.ms / evaluation.totalMs
      lines.push(`  ${ms(row.ms).padStart(12)} ${percent(part).padStart(8)}  ${row.name}`)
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
