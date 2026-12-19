// The project's side of the transform service (D305): the transform core over the project's
// transformers, plus the project's own resolver and the prefetch walk. The thread that hosts it
// calls `serve` for each request a worker makes and `step` between requests, so a worker's request
// is always answered before the next piece of prefetch work.
import { readFileSync } from 'node:fs'
import {
  createHostedRecordProbe,
  createHostService,
  describeTransformSetup,
  type HostService,
  LOCKFILE_NAMES,
  type ServiceStats,
  type TransformSetupState,
} from '@provino/transform'
import type {
  CoverageInstrumenter,
  SerializedLoaderConfig,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'
import { isThenable } from './internal/thenable.ts'
import { buildProjectResolver, pipelineOptions } from './project.ts'

/**
 * Options for `createProjectTransformService`.
 * @public
 */
export interface ProjectTransformServiceOptions {
  /** The transform cache's directory: the hosted entries are read and written there. */
  readonly hostedDir: string
  /**
   * The files the run will load first, in the order the workers will ask for them: the project's
   * setup files, then its test files in queue order. A file's place here is its queue index.
   */
  readonly priority: readonly string[]
  /**
   * Set for a run that collects coverage through the instrumenter. `shouldInstrument` is the
   * worker's own filter; without it only the files in `priority` (never instrumented) are
   * prefetched and every other file is made on demand.
   */
  readonly coverage?: {
    readonly shouldInstrument?: (path: string) => boolean
    /** The instrumenter the workers' pipelines have: its name is in their fingerprint. */
    readonly instrumenter?: CoverageInstrumenter
  }
  /**
   * Whether the service walks ahead of the workers from `priority` and from what it made (default
   * `true`). A service that only answers requests (another thread of the same setup) walks
   * nothing and keeps nothing to follow.
   */
  readonly prefetch?: boolean
  /**
   * Called with a rule's index when a transform demotes it (the transform wrote a stack formatter,
   * so the rule's files must be made in the worker), for the other services of the same setup.
   */
  readonly onDemote?: (rule: number) => void
}

/**
 * What a service did, for a test.
 * @public
 */
export interface ProjectServiceStats extends ServiceStats {
  /** Files the prefetch walk transformed. */
  readonly prefetched: number
  /** Files a worker's request transformed because the walk had not reached them. */
  readonly onDemand: number
}

/**
 * A project's transform service.
 * @public
 */
export interface ProjectTransformService {
  readonly fingerprint: string
  readonly stats: ProjectServiceStats
  /** Whether the service transforms `filename` (a rule takes it and Provino doesn't compile it). */
  takes(filename: string): boolean
  /** The reply to a worker's request, or `null` for one that has none. */
  serve(
    request: TransformServiceRequest,
  ): TransformServiceReply | Promise<TransformServiceReply> | null
  /** Starts a new walk from these files, in order (a watch run's selected files). */
  enqueue(roots: readonly string[]): void
  /** Does one module's prefetch work. Returns whether more is queued. */
  step(): boolean
  /**
   * Demotes rules by their index, as another service of the same setup did: every later request
   * for one is answered `run-here`, and the walk skips their files.
   */
  demote(rules: readonly number[]): void
}

type TransformRequestOf = Extract<TransformServiceRequest, { kind: 'transform' }>

interface Queued {
  readonly file: string
  readonly queue: number
  readonly depth: number
  readonly seq: number
}

function before(a: Queued, b: Queued): boolean {
  if (a.queue !== b.queue) return a.queue < b.queue
  if (a.depth !== b.depth) return a.depth < b.depth
  return a.seq < b.seq
}

/** A binary min-heap by (queue index, depth, arrival). */
class Heap {
  readonly #items: Queued[] = []
  get size(): number {
    return this.#items.length
  }
  clear(): void {
    this.#items.length = 0
  }
  push(item: Queued): void {
    const items = this.#items
    items.push(item)
    let at = items.length - 1
    while (at > 0) {
      const parent = (at - 1) >> 1
      const up = items[parent]
      if (up === undefined || !before(item, up)) break
      items[at] = up
      at = parent
    }
    items[at] = item
  }
  pop(): Queued | undefined {
    const items = this.#items
    const top = items[0]
    const last = items.pop()
    if (top === undefined || last === undefined) return undefined
    if (items.length === 0) return top
    let at = 0
    for (;;) {
      const left = at * 2 + 1
      if (left >= items.length) break
      const right = left + 1
      let child = left
      const l = items[left]
      const r = items[right]
      if (r !== undefined && l !== undefined && before(r, l)) child = right
      const smaller = items[child]
      if (smaller === undefined || !before(smaller, last)) break
      items[at] = smaller
      at = child
    }
    items[at] = last
    return top
  }
}

/**
 * The names a change to which makes the dependencies of a run different: the root `package.json`
 * and every lockfile. The watch session, the affected index and the transform service all take
 * their meaning of "a dependency changed" from this one list.
 * @internal
 */
export const DEPENDENCY_FILE_NAMES: readonly string[] = ['package.json', ...LOCKFILE_NAMES]

export { envDigest } from '@provino/transform'

/**
 * What decides whether a transform service a process kept may serve another run of the same
 * setup, or `null` for a project with no transform rules. Read from disk each time.
 * @internal
 */
export function describeProjectTransformSetup(
  root: string,
  config: SerializedLoaderConfig,
): TransformSetupState | null {
  const transform = config.transform
  if (transform === undefined || transform.rules.length === 0) return null
  return describeTransformSetup(root, transform)
}

/**
 * Makes the service for a project's transform setup, or `null` when the project has no transform
 * rules (a native project, or a ts-jest project Provino compiles itself, starts none).
 * @public
 */
export async function createProjectTransformService(
  root: string,
  config: SerializedLoaderConfig,
  options: ProjectTransformServiceOptions,
): Promise<ProjectTransformService | null> {
  const transform = config.transform
  if (transform === undefined || transform.rules.length === 0) return null
  const { resolver, tsconfig } = await buildProjectResolver(root, config)
  const core: HostService = await createHostService(transform, {
    hostedDir: options.hostedDir,
    cacheDir: config.cacheDir ?? false,
    ...(options.onDemote === undefined ? {} : { onDemote: options.onDemote }),
  })
  const prefetch = options.prefetch !== false
  const fingerprint = core.fingerprint
  // A file a worker already has the pipeline record of is never asked for: with the hosted entries
  // pruned beside a surviving record, transforming it here would load a transformer on a warm run.
  // The probe is built like the worker's pipeline (same options, the service's own host, whose keys
  // are the worker's), so its keys are the worker's.
  let probe: ReturnType<typeof createHostedRecordProbe> | undefined
  if (config.cacheDir !== undefined) {
    // A probe over a transformer that failed to load has no keys to make: the service does not
    // start, and a worker meets the same error itself.
    if (core.loadError !== undefined) throw core.loadError
    probe = createHostedRecordProbe({
      ...pipelineOptions(root, config, tsconfig, {
        transformers: core.host,
        instrumenter: options.coverage?.instrumenter,
      }),
      cache: { dir: config.cacheDir },
    })
  }
  const heap = new Heap()
  const best = new Map<string, { queue: number; depth: number }>()
  const processed = new Set<string>()
  let roots = new Set<string>()
  let seq = 0
  let prefetchTransforms = 0

  function queue(file: string, queued: number, depth: number): void {
    const known = best.get(file)
    if (processed.has(file)) return
    if (
      known !== undefined &&
      (known.queue < queued || (known.queue === queued && known.depth <= depth))
    ) {
      return
    }
    best.set(file, { queue: queued, depth })
    heap.push({ file, queue: queued, depth, seq: seq++ })
  }

  function load(roots_: readonly string[]): void {
    heap.clear()
    best.clear()
    processed.clear()
    seq = 0
    roots = new Set(roots_)
    roots_.forEach((file, index) => {
      queue(file, index, 0)
    })
  }

  /** Whether the file is made with the instrumenter: `null` when the walk can't tell. */
  function instrumentFor(file: string): boolean | null {
    if (roots.has(file) || options.coverage === undefined) return false
    const filter = options.coverage.shouldInstrument
    return filter === undefined ? null : filter(file)
  }

  function follow(file: string, queued: number, depth: number, deps: readonly string[]): void {
    for (const specifier of deps) {
      try {
        const found = resolver.resolve(specifier, {
          importer: file,
          kind: 'require',
          conditions: config.conditions,
        })
        if (found.type === 'file' && core.takes(found.path)) queue(found.path, queued, depth + 1)
      } catch {
        // A specifier that can't resolve is the worker's to report when it runs.
      }
    }
  }

  function visit(item: Queued): void {
    const { file } = item
    if (!core.takes(file)) return
    const instrument = instrumentFor(file)
    if (instrument === null) return
    let source: string
    try {
      source = readFileSync(file, 'utf8')
    } catch {
      return
    }
    const asked = core.serve({
      kind: 'key',
      service: fingerprint,
      filename: file,
      source,
      instrument,
      mode: 'sync',
    })
    if (asked === null || isThenable(asked) || asked.kind !== 'key') return
    if (probe?.({ filename: file, source, consumer: 'require', instrument }, asked.key) === true) {
      return
    }
    const ran = core.stats.transforms
    const request: TransformRequestOf = {
      kind: 'transform',
      service: fingerprint,
      filename: file,
      source,
      instrument,
      key: asked.key,
      mode: 'sync',
    }
    const reply = core.serve(request)
    if (reply === null || isThenable(reply) || reply.kind !== 'done') return
    prefetchTransforms += core.stats.transforms - ran
    const deps = core.depsOf(request)
    if (deps !== undefined) follow(file, item.queue, item.depth, deps)
  }

  if (prefetch) load(options.priority)

  const stats: ProjectServiceStats = {
    get loads() {
      return core.stats.loads
    },
    get transforms() {
      return core.stats.transforms
    },
    get prefetched() {
      return prefetchTransforms
    },
    get onDemand() {
      return core.stats.transforms - prefetchTransforms
    },
  }

  function forgetPaths(paths: readonly string[]): void {
    resolver.invalidate(paths)
    for (const path of paths) {
      processed.delete(path)
      best.delete(path)
    }
  }

  /** What a worker's request transformed that the walk has yet to follow: after its reply. */
  const followLater: TransformRequestOf[] = []

  function followOnDemand(request: TransformRequestOf): void {
    const { filename } = request
    const deps = core.depsOf(request)
    if (deps === undefined) return
    const known = best.get(filename)
    follow(filename, known?.queue ?? options.priority.length, known?.depth ?? 0, deps)
  }

  return {
    fingerprint,
    stats,
    takes: (filename) => core.takes(filename),
    serve(request) {
      if (request.kind === 'forget') forgetPaths(request.paths)
      const reply = core.serve(request)
      if (
        request.kind === 'transform' &&
        request.mode === 'sync' &&
        prefetch &&
        reply !== null &&
        !isThenable(reply) &&
        reply.kind === 'done'
      ) {
        processed.add(request.filename)
        followLater.push(request)
      }
      return reply
    },
    enqueue(roots) {
      if (prefetch) load(roots)
    },
    demote: (rules) => core.demote(rules),
    step() {
      // A worker's request was answered before this runs; its files are followed now.
      const request = followLater.shift()
      if (request !== undefined) {
        followOnDemand(request)
        return true
      }
      for (;;) {
        const next = heap.pop()
        if (next === undefined) return false
        if (processed.has(next.file)) continue
        processed.add(next.file)
        visit(next)
        return heap.size > 0
      }
    },
  }
}
