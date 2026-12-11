import type { NormalizedRun, RunEnvironment, RunRef } from '@provino/types'
import { max, median, quantile } from '../stats.ts'
import {
  type CpuFrame,
  type CpuProfile,
  sampleDurations,
  sampleTimes,
  stackOfNode,
} from './cpuprofile.ts'
import type { ProfileCache } from './options.ts'
import {
  BOOTSTRAP_FILE,
  COORDINATOR_FILE,
  classifySample,
  insideOf,
  isFileRun,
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
 * worker bootstrap), both in one process (`--pool inline`), or neither.
 * @public
 */
export type ProfileRole = 'coordinator' | 'worker' | 'inline' | 'other'

/**
 * Whether a role is a worker's: a worker process, or the one process of `--pool inline`.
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
    if (owned === undefined) continue
    if (COORDINATOR_FILE.test(owned.where)) coordinator = true
    if (BOOTSTRAP_FILE.test(owned.where)) worker = true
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
 * Which samples are a module's evaluation. `runner-phases`: Provino's `module-evaluate` phase (the
 * code a module's top level runs, under the loader's evaluation), in its workers. `jest-runtime`: a
 * sample whose innermost frame of Jest's own packages is `jest-runtime`'s, with code that is not
 * Jest's inside it (a module's top level, or a mock factory, that Jest's module registry runs).
 * @public
 */
export type EvaluationRule = 'runner-phases' | 'jest-runtime'

/**
 * The time spent evaluating modules, and by package: the package whose code the runner entered,
 * so a module's `require` of another (which goes back through the runner) counts to the one
 * required, not to the one requiring it.
 * @public
 */
export interface EvaluationSummary {
  readonly rule: EvaluationRule
  readonly totalMs: number
  /** Of the CPU the rule reads: the workers' for Provino, every process's for Jest (idle left out). */
  readonly share: number | undefined
  readonly meanMsPerFile: number | undefined
  /** By `node_modules` package, `user code`, or `(node internals)` when only those are inside it. */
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

/**
 * Jest's own packages, as a corpus repository installs them: a frame in one is the runner's. A
 * repository's own package named `jest-*` (an extension of `expect`) is not listed, so its code is
 * the user's.
 */
const JEST_PACKAGES: ReadonlySet<string> = new Set([
  'jest',
  'jest-cli',
  'jest-config',
  'jest-runtime',
  'jest-runner',
  'jest-circus',
  'jest-environment-node',
  'jest-environment-jsdom',
  'jest-resolve',
  'jest-resolve-dependencies',
  'jest-haste-map',
  'jest-worker',
  'jest-util',
  'jest-message-util',
  'jest-snapshot',
  'jest-mock',
  'jest-each',
  'jest-matcher-utils',
  'jest-diff',
  'jest-regex-util',
  'jest-validate',
  'jest-watcher',
  'jest-docblock',
  'jest-leak-detector',
  'jest-changed-files',
  'jest-pnp-resolver',
  'babel-jest',
  'babel-plugin-jest-hoist',
  'babel-preset-jest',
  'expect',
  'pretty-format',
])

/** The package a frame under `node_modules` is in (`@scope/name` or `name`), else `undefined`. */
function packageOf(frame: CpuFrame): string | undefined {
  const path = pathOf(frame.url)
  if (path === undefined) return undefined
  const modules = path.lastIndexOf('/node_modules/')
  if (modules < 0) return undefined
  const rest = path.slice(modules + '/node_modules/'.length).split('/')
  return rest.slice(0, rest[0]?.startsWith('@') === true ? 2 : 1).join('/')
}

function isJestFrame(frame: CpuFrame): boolean {
  const name = packageOf(frame)
  return name !== undefined && (JEST_PACKAGES.has(name) || name.startsWith('@jest/'))
}

/** `node:` internals and V8's own frames: they carry no package, so they are looked through. */
function isPlumbing(frame: CpuFrame): boolean {
  return frame.url === '' || frame.url.startsWith('node:')
}

/**
 * Walks a stack (innermost first) out to the first runner frame: the outermost code that is
 * neither the runner's nor plumbing before it is where the runner entered (`entry`).
 */
function entryOf(
  stack: readonly CpuFrame[],
  isRunner: (frame: CpuFrame) => boolean,
): { readonly entry: CpuFrame | undefined; readonly runner: CpuFrame | undefined } {
  let entry: CpuFrame | undefined
  for (const frame of stack) {
    if (isRunner(frame)) return { entry, runner: frame }
    if (!isPlumbing(frame)) entry = frame
  }
  return { entry, runner: undefined }
}

/** The evaluation's part of one profile. */
interface EvaluationDigest {
  readonly rule: EvaluationRule
  ms: number
  cpuMs: number
  readonly byPackage: Map<string, number>
}

/** An evaluation sample with only Node's internals and V8's own frames inside the runner's. */
const PLUMBING_ONLY = '(node internals)'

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
  const modules = path.lastIndexOf('/node_modules/')
  if (modules >= 0) {
    const rest = path.slice(modules + '/node_modules/'.length).split('/')
    const scoped = rest[0]?.startsWith('@') === true
    return rest.slice(0, scoped ? 2 : 1).join('/')
  }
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
 * When a worker's first test file started running (V8's microseconds): the time of its first sample
 * with `runFile` on the stack. Everything before it is the worker's start. `undefined` if the worker
 * ran no file.
 */
function firstFileStart(
  profile: CpuProfile,
  roots: PhaseRoots,
  times: Float64Array,
): number | undefined {
  // Whether a node has `runFile` on its stack, read up the parents once per node.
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
      if (isFileRun(node.frame, roots)) {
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
  /** A worker's start to its first test file, `undefined` if it ran none. */
  readonly bootToFirstFileMs: number | undefined
  readonly totals: Totals
  readonly groups: ReadonlyMap<string, number>
  readonly self: ReadonlyMap<string, SelfEntry>
}

/**
 * Sorts one profile's samples into phases and totals them. A worker's start is the time from its
 * first sample to its first sample with a test file running (`runFile` on the stack); those
 * samples count to `worker-start` and nowhere else. A profile that is neither a coordinator nor a
 * worker is kept out of the phase totals. Time is summed per call-tree node first, and each node
 * is classified once.
 * @public
 */
export function digestProfile(
  profile: CpuProfile,
  roots: PhaseRoots | undefined,
  repoRoot: string,
  /** With no roots, `jest` reads Jest's module evaluation (`jest-runtime`); else none is read. */
  runner?: 'jest',
): ProfileDigest {
  const role = roleOf(profile, roots)
  const worker = isWorkerRole(role)
  const times = sampleTimes(profile)
  const durations = sampleDurations(profile, times)
  const startEnd = roots !== undefined && worker ? firstFileStart(profile, roots, times) : undefined
  // The worker's start ends at its first sample with a file running; a worker that ran none is all
  // start.
  const inWindow = nodeMs(profile)
  const afterWindow = nodeMs(profile)
  for (let sample = 0; sample < profile.samples.length; sample++) {
    const id = profile.samples[sample] ?? 0
    const ms = (durations[sample] ?? 0) / 1000
    const starting = worker && (startEnd === undefined || (times[sample] ?? 0) < startEnd)
    ;(starting ? inWindow : afterWindow).add(id, ms)
  }

  const totals = emptyTotals()
  const counted = role === 'coordinator' || worker
  const rule: EvaluationRule | undefined =
    roots !== undefined ? 'runner-phases' : runner === 'jest' ? 'jest-runtime' : undefined
  const evaluation: EvaluationDigest | undefined =
    rule === undefined ? undefined : { rule, ms: 0, cpuMs: 0, byPackage: new Map() }
  const groups = new Map<string, number>()
  const self = new Map<string, SelfEntry>()
  const sort = (inStartWindow: boolean) => (id: number, ms: number) => {
    const stack = stackOfNode(profile, id)
    const frame = stack[0]
    if (frame === undefined) return
    let phase: Phase | undefined
    if (roots !== undefined) {
      const result = classifySample(stack, roots, { inStartWindow, worker: role === 'worker' })
      phase = result.phase
      if (counted) {
        tally(totals.phases, phase, ms)
        for (const name of result.structural) tally(totals.structural, name, ms)
        if (phase !== 'idle') totals.cpuMs += ms
      }
    }
    // Idle is a row of its own; it is no function and no package, whatever the runner.
    if (frame.functionName === '(idle)') return
    if (evaluation !== undefined) evaluate(evaluation, stack, phase, ms)
    tally(groups, groupOf(frame, repoRoot), ms)
    const key = `${frame.functionName}|${frame.url}|${frame.lineNumber}|${phase ?? ''}`
    const entry = self.get(key)
    if (entry === undefined) self.set(key, { frame, phase, ms })
    else entry.ms += ms
  }
  // Provino's evaluation is read in its workers; Jest's in every process (in band, the one).
  const evaluate = (
    into: EvaluationDigest,
    stack: readonly CpuFrame[],
    phase: Phase | undefined,
    ms: number,
  ): void => {
    let evaluated: CpuFrame | undefined
    if (into.rule === 'runner-phases' && roots !== undefined) {
      if (!worker) return
      into.cpuMs += ms
      if (phase !== 'module-evaluate') return
      evaluated = entryOf(stack, (each) => ownedOf(each, roots) !== undefined).entry
    } else {
      into.cpuMs += ms
      const { entry, runner: inner } = entryOf(stack, isJestFrame)
      if (entry === undefined || inner === undefined || packageOf(inner) !== 'jest-runtime') return
      evaluated = entry
    }
    into.ms += ms
    tally(
      into.byPackage,
      evaluated === undefined ? PLUMBING_ONLY : groupOf(evaluated, repoRoot),
      ms,
    )
  }
  inWindow.each(sort(true))
  afterWindow.each(sort(false))
  return {
    source: profile.source,
    role,
    evaluation,
    startTime: profile.startTime,
    endTime: profile.endTime,
    bootToFirstFileMs: startEnd === undefined ? undefined : (startEnd - profile.startTime) / 1000,
    totals,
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
  let offsetsNote: string | undefined
  let offsetsValid = false
  if (roots === undefined) {
    offsetsNote = 'no phase rows for this runner, so the processes are not compared'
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

  const processes = digests.map(
    (digest): ProcessSummary => ({
      source: digest.source,
      role: digest.role,
      lifetimeMs: (digest.endTime - digest.startTime) / 1000,
      bootToFirstFileMs: digest.bootToFirstFileMs,
      startOffsetMs:
        offsetsValid && coordinator !== undefined && isWorkerRole(digest.role)
          ? (digest.startTime - coordinator.startTime) / 1000
          : undefined,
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
  runner?: 'jest',
): ProfileSummary {
  return mergeDigests(
    profiles.map((profile) => digestProfile(profile, meta.roots, meta.repoRoot, runner)),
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
        : "code jest-runtime runs that is not Jest's own, in every process"
    const per =
      evaluation.meanMsPerFile === undefined ? '' : `, ${ms(evaluation.meanMsPerFile)} a test file`
    const share = evaluation.share === undefined ? '' : `, ${percent(evaluation.share)} of that CPU`
    lines.push(
      '',
      `module evaluation (${rule}): ${ms(evaluation.totalMs)}${share}${per}`,
      '  by package: where the runner entered its code (a require inside it counts to the package required)',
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
