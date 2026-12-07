// Shared externals evaluated again per file (D127, P42, D132, B23f). Two keys turn it on, and
// either opens the windows below (`reevaluatesExternals`, `../reevaluation.ts`):
// - `ModulePolicy.reevaluateHookingExternals`: a load that reads (or writes) a per-file global,
//   one the file's setup installed (a test hook, `expect`, the environment's `document`);
// - `ModulePolicy.reevaluatePatchingExternals`: a load that adds or replaces a key of the global,
//   which the environment's restore takes away after the file (msw's interceptors).
// What a window counts is the worker's watcher's business; this file only opens the windows and
// keeps what they learn.
// A node_modules package loads natively once per worker, but Jest evaluates it again in every test
// file's registry, so whatever it did as it loaded (`afterEach(cleanup)`, `expect.extend`, a
// `screen` bound to the file's `document`, a `jest.fn` of the file's `jest`, a global key) is the
// file's own. The worker learns which externals do that: the loader marks the window of each
// external's first native load from a user module or the runner, and the worker's watcher says
// whether the load did either inside it. Such an external, with every node_modules file its load
// evaluated, is inlined (loaded through the registry) from the next file on, so its top-level code
// runs again for each file. Outside a window nothing is watched, so steady-state loads pay one `Set` lookup.
// What imports such an external, and a dependency of one that only per-file files import (a
// registry a per-file plugin writes into), are evaluated per file too (D132): `settlePerFile` keeps
// that set over the part of the graph the worker knows.
import { createRequire, registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import type { ExternalLoadWatcher } from '@provino/types'
import { inGraph, packageDirOf } from '../graph/index.ts'

/** What a worker knows about the externals it evaluates per file. */
export interface ReevaluateState {
  /** The node_modules files inlined for every file from now on. */
  readonly active: Set<string>
  /** Learned while the file running now loaded them: active from the next file on. */
  readonly pending: Set<string>
  /** What was learned since `takeLearned` last said so, in the order it was (never a seeded one). */
  readonly learned: string[]
  readonly watchers: Set<ExternalLoadWatcher>
  /** Which externals are evaluated per file, from the seeds and the known graph (D132). */
  readonly perFile: PerFileGraph
  /** Whether a watched load is running: a load inside it is part of it, never a window of its own. */
  watching: boolean
  /** How much of what the process learned (`learnedInProcess`) this worker has adopted. */
  adopted: number
  /**
   * The externals whose module graph has top-level await, as far as a preload found (`preloadAsync`):
   * an ES module that imports one has a graph that awaits too (`markAsyncGraphs`), as in Node, so
   * it evaluates with the async wrapper and can import it through the registry (evaluated per file).
   */
  readonly awaitingExternals: Set<string>
  /** This worker's number in the process, for `evaluatedBy`. */
  readonly worker: number
}

/**
 * The part of the node_modules graph the worker knows (D132), and the set of files evaluated per
 * file that it makes: the edges of the static closure of every external the worker loaded from a
 * file or asked about at an edge, both ways, through the user modules a closure goes through
 * (workspace packages linked into `node_modules`). The seeds are the externals evaluated per file
 * for a reason of their own (`active`, D127 and D129; a file the transforms make a user module,
 * D130). The set is the seeds, every file that imports a file of the set (the reach rule), and the
 * dependencies of the set that `settlePerFile` lets join.
 *
 * The set only grows, and a file sees only what it stood at when the file's registry was created,
 * plus what reaches it since (`members`): what joins once the file has asked about an external
 * waits in `pending` for the next file (`promoteLearned`). So a file never holds a package's
 * native copy beside its own, and a package is never per file in one file and shared in the next.
 * The exception is a sibling a run-time load joins (`joinRuntimeSibling`): it is a member at once
 * when the running file has not loaded it yet, whatever the file asked about before.
 */
export interface PerFileGraph {
  /** Each indexed file's targets (files only, each once), set once per worker. */
  readonly edges: Map<string, readonly string[]>
  /** Each known target's importers, with how many of them are in the set and in the region. */
  readonly importers: Map<string, Importers>
  /**
   * The files evaluated per file in the file running now (`evaluatedPerFile` answers from it): the
   * externals, and the user modules a closure went through that are only loaded per file.
   */
  readonly members: Set<string>
  /**
   * What joined once the running file had asked about an external: members from the next file
   * (a sibling a run-time load joins waits here only when the file already holds its copy).
   */
  readonly pending: Set<string>
  /**
   * The join's candidates: files a file of the set reaches downward that are not in it (and that
   * the loader could evaluate), each kept out so far by an importer outside the set.
   */
  readonly region: Set<string>
  /** Files evaluated in every file for another reason (a served module): never block a join. */
  readonly elsewhere: Set<string>
  /** By package name, the indexed files that scan as dynamic and could load that package. */
  readonly dynamicByName: Map<string, string[]>
  /** Each dynamic file's bound (the package names it could load), for when it joins the set. */
  readonly dynamic: Map<string, ReadonlySet<string>>
  /** Region files whose importers changed since the last settle: decided again then. */
  readonly probes: Set<string>
  /** Whether the running file has asked about an external yet: what joins after that is pending. */
  answered: boolean
  /**
   * Which of the worker's files is running: 1 for its first (`promotePerFile` counts them as
   * their registries are created), 0 before any. No region join is decided during the first
   * (`settlePerFile`).
   */
  file: number
  /** How many of `active`, of the claims' user modules and of the mapped targets are seeds. */
  primedActive: number
  primedClaimed: number
  primedMapped: number
}

/** A file's importers, and how many are in the set (or `elsewhere`) and in the region. */
export interface Importers {
  readonly files: string[]
  inSet: number
  inRegion: number
}

function createPerFileGraph(): PerFileGraph {
  return {
    edges: new Map(),
    importers: new Map(),
    members: new Set(),
    pending: new Set(),
    region: new Set(),
    elsewhere: new Set(),
    dynamicByName: new Map(),
    dynamic: new Map(),
    probes: new Set(),
    answered: false,
    file: 0,
    primedActive: 0,
    primedClaimed: 0,
    primedMapped: 0,
  }
}

/** What the set is made from besides the graph, built once per worker. */
export interface PerFileSources {
  /** The `node_modules` files the transforms made user modules, append-only (D130). */
  readonly claimed: readonly string[]
  /**
   * The node_modules files a name-mapping rule sends an edge to where Node would load another file,
   * with their own package's files (`noteMappedTarget` in `inline.ts`), append-only.
   */
  readonly mapped: readonly string[]
  /** The externals the worker has loaded natively so far (by path, or a builtin's `node:` id). */
  readonly loaded: ReadonlyMap<string, unknown>
  /** Whether a node_modules file can be evaluated per file at all (no addon or WebAssembly). */
  readonly keep: (path: string) => boolean
}

/** A join refused because a file that scans as dynamic (outside the set) could load `target`. */
export interface DynamicRefusal {
  readonly target: string
  readonly dynamic: string
}

const NO_TARGETS: readonly string[] = []
const NO_REFUSALS: readonly DynamicRefusal[] = []
const EMPTY: ReadonlySet<string> = new Set()

function importersOf(graph: PerFileGraph, path: string): Importers {
  let importers = graph.importers.get(path)
  if (importers === undefined) {
    importers = { files: [], inSet: 0, inRegion: 0 }
    graph.importers.set(path, importers)
  }
  return importers
}

function inSet(graph: PerFileGraph, path: string): boolean {
  return graph.members.has(path) || graph.pending.has(path)
}

/** Whether the loader can evaluate `path` itself: a user module, or a `keep` node_modules file. */
function candidate(path: string, keep: (path: string) => boolean): boolean {
  return !inGraph(path) || keep(path)
}

/** The importers of `path` outside the set and the region: files that load it natively. */
function sharedImporters(graph: PerFileGraph, path: string): number {
  const importers = graph.importers.get(path)
  return importers === undefined ? 0 : importers.files.length - importers.inSet - importers.inRegion
}

/** The package a node_modules file belongs to, by name (`@scope/name`), or `null`. */
function packageNameOf(path: string): string | null {
  const dir = packageDirOf(path)
  return dir === null
    ? null
    : dir.slice(dir.lastIndexOf('/node_modules/') + '/node_modules/'.length)
}

/** Puts `path` and its downward closure outside the set into the region, each to be probed. */
function enterRegion(graph: PerFileGraph, path: string, keep: (path: string) => boolean): void {
  const stack = [path]
  while (stack.length > 0) {
    const current = stack.pop()
    if (current === undefined || graph.region.has(current)) continue
    graph.region.add(current)
    graph.probes.add(current)
    // A file evaluated per file elsewhere is counted with the set already.
    const counted = graph.elsewhere.has(current)
    for (const target of graph.edges.get(current) ?? NO_TARGETS) {
      if (!counted) importersOf(graph, target).inRegion++
      graph.probes.add(target)
      if (!inSet(graph, target) && candidate(target, keep)) stack.push(target)
    }
  }
}

/**
 * Puts `path` in the set, with every file that imports it (the reach rule): in `members` when
 * `effective` (the running file may evaluate it per file now), else in `pending`. A pending file
 * that a member reaches is made a member. What it imports is a candidate from now on.
 */
function joinSet(
  graph: PerFileGraph,
  path: string,
  effective: boolean,
  keep: (path: string) => boolean,
): void {
  const stack: [string, boolean][] = [[path, effective]]
  while (stack.length > 0) {
    const next = stack.pop()
    if (next === undefined) break
    const [current, now] = next
    if (graph.members.has(current)) continue
    if (graph.pending.has(current)) {
      if (!now) continue
      // Pending until a member reached it: what imports it reaches a member too.
      graph.pending.delete(current)
      graph.members.add(current)
      for (const importer of graph.importers.get(current)?.files ?? NO_TARGETS) {
        stack.push([importer, true])
      }
      continue
    }
    ;(now ? graph.members : graph.pending).add(current)
    const fromRegion = graph.region.delete(current)
    const counted = graph.elsewhere.has(current)
    const bound = graph.dynamic.get(current)
    for (const target of graph.edges.get(current) ?? NO_TARGETS) {
      const importers = importersOf(graph, target)
      if (!counted) {
        if (fromRegion) importers.inRegion--
        importers.inSet++
      }
      if (inSet(graph, target)) continue
      if (!candidate(target, keep)) continue
      if (graph.region.has(target)) graph.probes.add(target)
      else enterRegion(graph, target, keep)
    }
    // A dynamic file in the set loads through the registry: what it bounded may join now.
    if (bound !== undefined) {
      for (const file of graph.region) {
        const name = packageNameOf(file)
        if (name !== null && bound.has(name)) graph.probes.add(file)
      }
    }
    for (const importer of graph.importers.get(current)?.files ?? NO_TARGETS) {
      stack.push([importer, now || !graph.answered])
    }
  }
}

/**
 * Puts `path`'s edges in the graph, once per worker. `dynamic` is the package names a file that
 * scans as dynamic could load (`null` for a file the scan reads whole), `elsewhere` whether the
 * file is evaluated in every file for another reason (so it never keeps a dependency shared).
 */
export function indexFile(
  graph: PerFileGraph,
  path: string,
  targets: readonly string[],
  dynamic: ReadonlySet<string> | null,
  elsewhere: boolean,
  keep: (path: string) => boolean,
): void {
  if (graph.edges.has(path)) return
  graph.edges.set(path, targets.length === 0 ? NO_TARGETS : targets)
  if (elsewhere) graph.elsewhere.add(path)
  if (dynamic !== null) {
    graph.dynamic.set(path, dynamic)
    for (const name of dynamic) {
      const files = graph.dynamicByName.get(name)
      if (files === undefined) graph.dynamicByName.set(name, [path])
      else files.push(path)
    }
  }
  const counted = inSet(graph, path) || elsewhere
  const below = inSet(graph, path) || graph.region.has(path)
  let reaches = false
  let reachesMember = false
  for (const target of targets) {
    const importers = importersOf(graph, target)
    importers.files.push(path)
    if (counted) importers.inSet++
    else if (graph.region.has(path)) importers.inRegion++
    if (graph.members.has(target)) reachesMember = true
    if (inSet(graph, target)) reaches = true
    else if (below && candidate(target, keep)) {
      if (graph.region.has(target)) graph.probes.add(target)
      else enterRegion(graph, target, keep)
    }
  }
  if (reaches && !inSet(graph, path)) joinSet(graph, path, reachesMember || !graph.answered, keep)
}

/** The dynamic files outside the set (and not in `within`) that could load `path` natively. */
function dynamicLoaders(
  graph: PerFileGraph,
  path: string,
  within: ReadonlySet<string>,
): readonly string[] {
  const name = packageNameOf(path)
  const files = name === null ? undefined : graph.dynamicByName.get(name)
  if (files === undefined) return NO_TARGETS
  return files.filter((file) => file !== path && !inSet(graph, file) && !within.has(file))
}

/**
 * Decides the probed region files: the greatest set of them (and of the region files they reach
 * whose every importer is in the set or the region) whose importers are all in the set or in it,
 * and joins it. A region file with an importer outside both (a shared package, or a dynamic file
 * outside the set that could load it, `dynamicLoaders`) is dropped, and so is what only reaches the
 * set through a dropped one. The rest joins: a cycle below a per-file package too, which no
 * least fixed point admits. Each settle touches only the probed files and what they reach, and an
 * edge between two files outside the set and the region probes nothing.
 */
function joinProbed(
  graph: PerFileGraph,
  keep: (path: string) => boolean,
  refusals: DynamicRefusal[],
): void {
  while (graph.probes.size > 0) {
    const area = new Set<string>()
    const stack: string[] = []
    for (const probe of graph.probes) {
      if (graph.region.has(probe) && sharedImporters(graph, probe) === 0) stack.push(probe)
    }
    graph.probes.clear()
    while (stack.length > 0) {
      const current = stack.pop()
      if (current === undefined || area.has(current)) continue
      area.add(current)
      for (const target of graph.edges.get(current) ?? NO_TARGETS) {
        if (graph.region.has(target) && sharedImporters(graph, target) === 0) stack.push(target)
      }
    }
    if (area.size === 0) return
    // Per file of the area: its importers outside the set and the area (in the region, dropped).
    const outside = new Map<string, number>()
    for (const file of area) outside.set(file, importersOf(graph, file).inRegion)
    for (const file of area) {
      for (const target of graph.edges.get(file) ?? NO_TARGETS) {
        const count = outside.get(target)
        if (count !== undefined) outside.set(target, count - 1)
      }
    }
    const dropped = new Set<string>()
    const drop: string[] = []
    for (const file of area) {
      const loaders = dynamicLoaders(graph, file, area)
      const first = loaders[0]
      if (first !== undefined) {
        if ((outside.get(file) ?? 0) === 0) refusals.push({ target: file, dynamic: first })
        outside.set(file, (outside.get(file) ?? 0) + loaders.length)
      }
      if ((outside.get(file) ?? 0) > 0) drop.push(file)
    }
    while (drop.length > 0) {
      const file = drop.pop()
      if (file === undefined || dropped.has(file)) continue
      dropped.add(file)
      for (const target of graph.edges.get(file) ?? NO_TARGETS) {
        if (!area.has(target) || dropped.has(target)) continue
        outside.set(target, (outside.get(target) ?? 0) + 1)
        drop.push(target)
      }
      const bound = graph.dynamic.get(file)
      if (bound === undefined) continue
      for (const target of area) {
        const name = packageNameOf(target)
        if (target !== file && !dropped.has(target) && name !== null && bound.has(name)) {
          refusals.push({ target, dynamic: file })
          drop.push(target)
        }
      }
    }
    for (const file of area) {
      if (!dropped.has(file)) joinSet(graph, file, !graph.answered, keep)
    }
  }
}

/**
 * Settles the set before `evaluatedPerFile` answers for `path`: when the seeds grew, indexes what
 * the worker loaded natively (so a shared importer an earlier file loaded counts) and the new
 * seeds, and puts them in the set; indexes `path`; then decides what the changes probed
 * (`joinProbed`). `index` indexes a file's closure (`indexClosure` in `inline.ts`). Returns the
 * joins a dynamic file refused, for the caller to report.
 *
 * During the worker's first file nothing of the region is decided: its probes wait for the next
 * file's first settle, which decides them knowing every external the first file asked about. A
 * worker seeded from the results cache has its seeds from its first question, before any file has
 * loaded a shared importer of their dependencies, so a join decided then would see no importer
 * and take each seed's whole closure; a cold worker learns the same seeds in its first file and
 * joins them at its second, knowing what that file loaded. So a seed is per file from the first
 * file on (and what reaches it, by the reach rule), and its dependencies are shared in the first
 * file, as everything is in a cold worker's, and join from the second when no shared importer is
 * known.
 */
export function settlePerFile(
  state: ReevaluateState,
  sources: PerFileSources,
  index: (path: string) => void,
  path: string,
): readonly DynamicRefusal[] {
  const graph = state.perFile
  const { active } = state
  const { claimed, mapped, keep } = sources
  if (
    graph.primedActive !== active.size ||
    graph.primedClaimed !== claimed.length ||
    graph.primedMapped !== mapped.length
  ) {
    for (const loaded of sources.loaded.keys()) if (inGraph(loaded)) index(loaded)
    let at = 0
    for (const seed of active) {
      if (at++ < graph.primedActive) continue
      index(seed)
      joinSet(graph, seed, !graph.answered, keep)
    }
    for (let next = graph.primedClaimed; next < claimed.length; next++) {
      const seed = claimed[next]
      if (seed === undefined) continue
      index(seed)
      joinSet(graph, seed, !graph.answered, keep)
    }
    for (let next = graph.primedMapped; next < mapped.length; next++) {
      const seed = mapped[next]
      if (seed === undefined) continue
      index(seed)
      joinSet(graph, seed, !graph.answered, keep)
    }
    graph.primedActive = active.size
    graph.primedClaimed = claimed.length
    graph.primedMapped = mapped.length
  }
  index(path)
  if (graph.probes.size === 0 || graph.file === 1) return NO_REFUSALS
  const refusals: DynamicRefusal[] = []
  joinProbed(graph, keep, refusals)
  return refusals.length === 0 ? NO_REFUSALS : refusals
}

/**
 * A run-time load (a computed `require` or `import()`) by `importer` of `path`, an edge the static
 * scan could not follow: when `importer` is in the set and `path` is an evaluable file of its own
 * package, `path` joins the set (in `members` when `effective`, else in `pending`), with what
 * reaches it. Jest evaluates every file of a package per test file, so a package's per-file module
 * that loads a sibling by a computed path (`name + '/src/Plugin.js'`) gets that file's copy; shared,
 * state the sibling keeps (a cache that says the package has initialised) would split from the
 * per-file objects beside it. Only the file the edge loads joins, never the rest of its package, and
 * never a file of another package (a computed `require` of a dependency, which a shared package may
 * load too). Nothing for an importer the scan reads whole: every edge it has is in the graph.
 *
 * The join keeps the region rule's two refusals (D132: no upward cascade): a sibling a shared
 * importer loads natively stays shared (else that importer, and what imports it, would turn per
 * file by the reach rule), and so does one a dynamic file outside the set could load (else the file
 * would hold that file's native copy beside its own), which is returned for the caller to report.
 */
export function joinRuntimeSibling(
  graph: PerFileGraph,
  importer: string,
  path: string,
  effective: boolean,
  keep: (path: string) => boolean,
  index: (path: string) => void,
): DynamicRefusal | null {
  if (!graph.dynamic.has(importer) || !graph.members.has(importer)) return null
  if (graph.members.has(path) || !candidate(path, keep)) return null
  if (!effective && graph.pending.has(path)) return null
  const dir = packageDirOf(importer)
  if (dir === null || packageDirOf(path) !== dir) return null
  // A static edge: the set's own rules decide it.
  if ((graph.edges.get(importer) ?? NO_TARGETS).includes(path)) return null
  if (sharedImporters(graph, path) > 0) return null
  const loader = dynamicLoaders(graph, path, EMPTY)[0]
  if (loader !== undefined) return { target: path, dynamic: loader }
  index(path)
  joinSet(graph, path, effective, keep)
  return null
}

/** Makes what joined while the last file ran a member: called as a file's registry is created. */
function promotePerFile(graph: PerFileGraph): void {
  graph.answered = false
  graph.file++
  if (graph.pending.size === 0) return
  for (const path of graph.pending) graph.members.add(path)
  graph.pending.clear()
}

export function createReevaluateState(): ReevaluateState {
  const worker = attributeNativeLoads()
  return {
    active: new Set(),
    pending: new Set(),
    learned: [],
    watchers: new Set(),
    perFile: createPerFileGraph(),
    watching: false,
    adopted: 0,
    awaitingExternals: new Set(),
    worker,
  }
}

/** Makes `paths` active (an earlier run's set); the per-file set sees them on its next question. */
export function activate(state: ReevaluateState, paths: Iterable<string>): void {
  for (const path of paths) state.active.add(path)
}

/**
 * Makes `paths` active from the next file on, as `activate` does (`Loader.reevaluateExternals`:
 * an earlier run's set, or shared modules the file's environment says it left holding its own
 * work). One Node evaluated natively in this process (it is in Node's cache) goes on
 * `learnedInProcess` too, so a later worker in the process doesn't take that evaluation either.
 */
export function seed(state: ReevaluateState, paths: Iterable<string>): void {
  for (const path of paths) {
    state.active.add(path)
    if (nativeCache[path] !== undefined) publish(path)
  }
}

/**
 * Every file a worker of this process learned, in the order it did. Node's module cache is the
 * process's, not a worker's: under `--pool inline`, or several projects in band, a later worker's
 * native load of a file an earlier worker learned gets the copy Node evaluated for the earlier
 * worker's file, so no window sees it read or write anything and the file would stay shared with a
 * stale copy. Each worker adopts this list as its files start (`adoptLearnedInProcess`). A worker
 * thread or a child process has a module instance, and a Node cache, of its own.
 */
const learnedInProcess: string[] = []
const learnedInProcessSet = new Set<string>()

/** Learns `file`, unless it is evaluated per file already: pending, and one more for `takeLearned`. */
function learn(state: ReevaluateState, file: string): void {
  if (state.active.has(file) || state.pending.has(file)) return
  state.pending.add(file)
  state.learned.push(file)
  publish(file)
}

/** Puts `file` on `learnedInProcess`, once. */
function publish(file: string): void {
  if (learnedInProcessSet.has(file)) return
  learnedInProcessSet.add(file)
  learnedInProcess.push(file)
}

/** Learns `path` and the files of its own package its static closure reaches that `keep` accepts. */
function learnPackage(
  state: ReevaluateState,
  path: string,
  keep: (file: string) => boolean,
  ownPackage: (file: string) => readonly string[],
): void {
  learn(state, path)
  for (const file of ownPackage(path)) if (keep(file)) learn(state, file)
}

/**
 * Which worker of this process first had each file in Node's cache: its `ReevaluateState.worker`,
 * `0` for the process itself (what loaded before any loader was made, the coordinator's own
 * modules). Filled as each worker's loader is made (`attributeNativeLoads`), from what Node's
 * cache gained since the one before: one read of the cache per worker, nothing per load. A worker
 * that runs beside another (none does: an inline pool runs one worker at a time) would have its
 * loads charged to the one made after it, which only ever keeps a file shared.
 */
const evaluatedBy = new Map<string, number>()
let lastWorker = 0

/** Charges what Node's cache gained since the last loader was made to that loader's worker. */
function attributeNativeLoads(): number {
  for (const file of Object.keys(nativeCache)) {
    if (!evaluatedBy.has(file)) evaluatedBy.set(file, lastWorker)
  }
  lastWorker++
  return lastWorker
}

/**
 * Whether Node's cache holds `path` as another worker of this process evaluated it: a native load
 * of it now evaluates nothing, so no window can see what it reads or writes.
 */
function evaluatedByAnother(state: ReevaluateState, path: string): boolean {
  if (nativeCache[path] === undefined) return false
  const worker = evaluatedBy.get(path)
  return worker !== undefined && worker !== 0 && worker !== state.worker
}

/**
 * Evaluates `path`, with the files of its own package its closure reaches, per file from the
 * next file on, without handing it out as learned (`takeLearned`): Node holds another worker's
 * evaluation of it, made for that worker's file and environment, and this worker can't tell
 * whether it read or wrote anything per file.
 */
function adoptPackage(
  state: ReevaluateState,
  path: string,
  keep: (file: string) => boolean,
  ownPackage: (file: string) => readonly string[],
): void {
  for (const file of [path, ...ownPackage(path)]) {
    if (file !== path && !keep(file)) continue
    if (!state.active.has(file)) state.pending.add(file)
  }
}

/**
 * Makes active what any worker of this process learned since this one last looked, each file that
 * `keep` accepts (the loader can evaluate it): Node holds that file evaluated for another worker's
 * file, so this worker evaluates it per file from the file starting now. Called as a file's
 * registry is created; none of it is handed out by `takeLearned` (it is not this worker's to keep).
 */
export function adoptLearnedInProcess(
  state: ReevaluateState,
  keep: (path: string) => boolean,
): void {
  for (; state.adopted < learnedInProcess.length; state.adopted++) {
    const file = learnedInProcess[state.adopted]
    if (file !== undefined && !state.pending.has(file) && keep(file)) state.active.add(file)
  }
}

const NOTHING_LEARNED: readonly string[] = []

/** What was learned since the last call (each file once, not a seeded one); no allocation for none. */
export function takeLearned(state: ReevaluateState): readonly string[] {
  return state.learned.length === 0 ? NOTHING_LEARNED : state.learned.splice(0)
}

/** Node's own module cache: what a native `require` adds an entry to, in load order. */
const nativeCache: NodeJS.Require['cache'] = createRequire(import.meta.url).cache

/**
 * Notes, until the returned call removes it, the file of every module Node loads in this thread.
 * Node's require cache holds a module `require` was given, and a CommonJS module's own requires,
 * but not the ES modules an ES module imports: a learned package's ES-module-only dependency would
 * be left out of what its load evaluated, and stay shared. Node loads a module once per thread, so
 * a module loaded inside the window is one the window evaluated. One synchronous load hook, only
 * while a window is open (registering and removing one costs about 2 µs, `local`, Node 24).
 */
function noteLoads(urls: string[]): () => void {
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith('file:')) urls.push(url)
      return nextLoad(url, context)
    },
  })
  return () => hooks.deregister()
}

/**
 * Runs `load`, the first native load of the external at `path`, as a watched window when anyone
 * watches and no window is open. When a watcher says a per-file global was read, `path`, the files
 * of its own package its static closure reaches (`ownPackage`: an ES module a `require(esm)`
 * evaluated is not in Node's cache), every file the load added to Node's cache and every file Node
 * loaded inside the window (`noteLoads`: the ES modules an ES module imported) are learned,
 * each that `keep` accepts (a node_modules file the loader could evaluate itself), active from the
 * next file on. A load that throws after such a read is learned too: the next file evaluates it
 * (and meets its error) through its registry, as Jest's would, instead of watching it again. So is
 * one Node refused for top-level await (`ERR_REQUIRE_ASYNC_MODULE`, `learnUnwatchable`), with
 * every module of its graph Node loaded before refusing it: one that awaits in another package is
 * among them, and would otherwise be Node's shared copy under a package evaluated per file.
 *
 * Every window a watcher opened is closed, whatever throws: a watcher that throws as it opens (the
 * load is then not run, and its error is thrown), the load, or another window's end (each end is
 * called; the first end's error is thrown after the load's result is known, unless the load threw).
 */
export function watchedLoad<T>(
  state: ReevaluateState,
  path: string,
  load: () => T,
  keep: (file: string) => boolean,
  ownPackage: (file: string) => readonly string[],
): T {
  if (state.watching || state.watchers.size === 0 || state.active.has(path)) return load()
  const ends: (() => boolean)[] = []
  /** Node's cache before the load: read only once a window is open, as only then can it learn. */
  let before: readonly string[] | undefined
  /** The URLs Node loaded inside the window (`noteLoads`), noted only once a window is open. */
  const loaded: string[] = []
  /** Node holds `path` as another worker evaluated it (`evaluatedByAnother`). */
  let foreign = false
  let stopNoting: (() => void) | undefined
  let loadFailed = false
  /** Node refused the load for top-level await, having loaded the graph and evaluated none of it. */
  let unwatchable = false
  state.watching = true
  try {
    for (const watcher of state.watchers) {
      const end = watcher(path)
      if (end !== null) ends.push(end)
    }
    if (ends.length > 0) {
      before = Object.keys(nativeCache)
      foreign = evaluatedByAnother(state, path)
      stopNoting = noteLoads(loaded)
    }
    try {
      return load()
    } catch (error) {
      loadFailed = true
      unwatchable = (error as { code?: unknown } | null)?.code === 'ERR_REQUIRE_ASYNC_MODULE'
      throw error
    }
  } finally {
    stopNoting?.()
    state.watching = false
    let perFile = false
    let failure: { readonly error: unknown } | undefined
    for (const end of ends) {
      try {
        if (end()) perFile = true
      } catch (error) {
        failure ??= { error }
      }
    }
    // A graph that awaits is taken to be per file (`learnUnwatchable`), all of it: what the window
    // loaded names its modules in every package, the one that awaits among them.
    if ((perFile || unwatchable) && before !== undefined) {
      const known = new Set(before)
      learnPackage(state, path, keep, ownPackage)
      for (const file of Object.keys(nativeCache)) {
        if (!known.has(file) && keep(file)) learn(state, file)
      }
      // An ES module's import of a CommonJS file Node had cached already goes through the hook too.
      for (const url of loaded) {
        const file = fileURLToPath(url)
        if (!known.has(file) && keep(file)) learn(state, file)
      }
    } else if (foreign) {
      adoptPackage(state, path, keep, ownPackage)
    }
    // biome-ignore lint/correctness/noUnsafeFinally: an end that threw must not pass silently.
    if (failure !== undefined && !loadFailed) throw failure.error
  }
}

/**
 * Learns `path` without a window, when anyone watches: its graph has top-level await, so no
 * synchronous `require` can load it inside a window (`ERR_REQUIRE_ASYNC_MODULE`, thrown before
 * anything is evaluated), and an asynchronous window would take in whatever else runs while it
 * awaits (D221). What it reads or writes as it loads can't be seen, so it is taken to be per file:
 * the file loading it now keeps Node's evaluation, made for it, and the next file evaluates it
 * again, with the files of its own package its static closure reaches (`ownPackage`); its other
 * dependencies follow by D132's join. Its path goes in `awaitingExternals` either way.
 */
export function learnUnwatchable(
  state: ReevaluateState,
  path: string,
  keep: (file: string) => boolean,
  ownPackage: (file: string) => readonly string[],
): void {
  // Its importers wait for it whether or not anyone watches (`awaitingExternals`).
  state.awaitingExternals.add(path)
  if (state.watchers.size === 0) return
  learnPackage(state, path, keep, ownPackage)
}

/**
 * Makes what the last file learned active, and what joined the per-file set while it ran a member:
 * called as a file's registry is created.
 */
export function promoteLearned(state: ReevaluateState): void {
  promotePerFile(state.perFile)
  if (state.pending.size === 0) return
  activate(state, state.pending)
  state.pending.clear()
}
