import { fileURLToPath } from 'node:url'
import { USER_CALL_FRAME } from '@provino/core'
import type { CpuFrame } from './cpuprofile.ts'

/**
 * The rows a profile's samples are sorted into. Every sample is in exactly one.
 * @public
 */
export const PHASES = [
  'worker-start',
  'transform',
  'resolve',
  'module-load',
  'module-evaluate',
  'environment',
  'test-runtime',
  'test-bodies',
  'messaging',
  'reporting',
  'coordinator',
  'gc',
  'program',
  'idle',
  'unattributed',
] as const

/**
 * One row of the phase table.
 * @public
 */
export type Phase = (typeof PHASES)[number]

/**
 * The structural differences from Jest, and the runner's own loading work around a module's
 * evaluation (linking, building a module's record, reading the transform cache, making a file's
 * context), that get a row of their own. A sample can count to one of these and to its phase: they
 * say how much of a phase one named function accounts for.
 * @public
 */
export const STRUCTURAL = [
  'fork-start',
  'process-copy',
  'file-registry',
  'wrapper-compile',
  'link',
  'record-build',
  'transform-cache-read',
  'context-create',
] as const

/**
 * One structural row.
 * @public
 */
export type Structural = (typeof STRUCTURAL)[number]

/**
 * Which code is the runner's: `source` is `<root>/<package>/src/**` (`root` is the repository's
 * `packages` directory), `built` and `self` are the files of a `dist` directory (`root`),
 * mapped by chunk name. In `self` the runner is the installed one, and every `packages/*` frame is
 * the code under test. `regions` is the bundle's region map as read when the profile was taken
 * (`parseRegions` per chunk, keyed by the chunk's path inside `root`); without it a built frame is
 * placed by its chunk's name alone.
 * @public
 */
export interface PhaseRoots {
  readonly kind: 'source' | 'built' | 'self'
  readonly root: string
  readonly regions?: RegionMap
}

/**
 * A runner-owned frame: where it is (`<package>/src/<file>` in source, the file's path inside
 * `dist` otherwise) and its function's name, without a class prefix or a bundler's `$1` suffix.
 * @public
 */
export interface OwnedFrame {
  readonly where: string
  readonly fn: string
  /**
   * In a built chunk, the source file (`<package>/src/<file>`) the bundle's region comment puts
   * the frame's line in; `undefined` in source roots and where the chunk has no such region.
   */
  readonly source?: string
}

/**
 * The file path of a frame's url: a `file:` URL's, or an absolute path as it is; `undefined` for
 * anything else (`node:` internals, V8's native frames, a malformed URL).
 * @public
 */
export function pathOf(url: string): string | undefined {
  if (url.startsWith('file:')) {
    try {
      return fileURLToPath(url)
    } catch {
      return undefined
    }
  }
  return url.startsWith('/') ? url : undefined
}

/**
 * `path` relative to `root` when it is inside it, else `undefined`.
 * @public
 */
export function insideOf(path: string, root: string): string | undefined {
  const prefix = root.endsWith('/') ? root : `${root}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined
}

const BUNDLER_SUFFIX = /\$\d+$/
const SOURCE_FILE = /^[^/]+\/src\//

/** A function's name as the rules read it: no `Class.` prefix, no `$1` suffix a bundler added. */
function plainName(name: string): string {
  return name.slice(name.lastIndexOf('.') + 1).replace(BUNDLER_SUFFIX, '')
}

// A bundler writes `// ../<package>/src/<file>.ts` above each module it inlines.
const REGION_COMMENT = /^\/\/ (?:\.\.\/([^ ]+\.(?:ts|js|mjs|cjs))|(node_modules\/\S+))$/

/**
 * Where a source file's code starts in a built chunk: the 0-based line of the bundle's comment.
 * @public
 */
export interface Region {
  readonly line: number
  readonly source: string
}

/**
 * Each chunk's regions, by the chunk's path inside the `dist` directory. A chunk with none is
 * present with an empty list.
 * @public
 */
export type RegionMap = ReadonlyMap<string, readonly Region[]>

/**
 * The chunks whose frames the regions place: the ones that hold several packages. A summary notes
 * one of these that yields no regions, which means the bundler's comment format changed.
 * @public
 */
export const REGION_CHUNKS: readonly string[] = ['loading.js', 'shared.js']

/**
 * The regions of one chunk's text, in line order.
 * @public
 */
export function parseRegions(text: string): readonly Region[] {
  const found: Region[] = []
  const lines = text.split('\n')
  for (let line = 0; line < lines.length; line++) {
    const match = REGION_COMMENT.exec(lines[line] ?? '')
    const source = match?.[1] ?? match?.[2]
    if (source !== undefined) found.push({ line, source })
  }
  return found
}

/**
 * The names in `REGION_CHUNKS` that `regions` holds no region for.
 * @public
 */
export function chunksWithoutRegions(regions: RegionMap): readonly string[] {
  return REGION_CHUNKS.filter((name) => (regions.get(name)?.length ?? 0) === 0)
}

/** The source file whose region holds `line` (0-based, as V8 numbers it). */
function sourceAt(regions: readonly Region[], line: number): string | undefined {
  let low = 0
  let high = regions.length - 1
  let found: Region | undefined
  while (low <= high) {
    const middle = (low + high) >> 1
    const region = regions[middle]
    if (region === undefined) break
    if (region.line <= line) {
      found = region
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found?.source
}

function ownedUncached(frame: CpuFrame, roots: PhaseRoots): OwnedFrame | undefined {
  const path = pathOf(frame.url)
  if (path === undefined) return undefined
  const inside = insideOf(path, roots.root)
  if (inside === undefined) return undefined
  const fn = plainName(frame.functionName)
  if (roots.kind === 'source') {
    // `<package>/src/…` only: a generated suite under `bench/.suites` is not the runner's.
    return SOURCE_FILE.test(inside) ? { where: inside, fn } : undefined
  }
  if (inside.includes('node_modules/')) return undefined
  const regions = roots.regions?.get(inside)
  const source = regions === undefined ? undefined : sourceAt(regions, frame.lineNumber)
  return source === undefined ? { where: inside, fn } : { where: inside, fn, source }
}

// A frame is read once per roots, however many nodes, stacks and rules ask: `null` is "not owned".
const OWNED = new WeakMap<PhaseRoots, WeakMap<CpuFrame, OwnedFrame | null>>()

/**
 * The runner-owned view of a frame, or `undefined` for code that isn't the runner's (user code,
 * third-party code, `node:` internals, V8's natives). Read once per frame and roots.
 * @public
 */
export function ownedOf(frame: CpuFrame, roots: PhaseRoots): OwnedFrame | undefined {
  let frames = OWNED.get(roots)
  if (frames === undefined) {
    frames = new WeakMap()
    OWNED.set(roots, frames)
  }
  const known = frames.get(frame)
  if (known !== undefined) return known ?? undefined
  const owned = ownedUncached(frame, roots)
  frames.set(frame, owned ?? null)
  return owned
}

type Match = { readonly phase: Phase; readonly below?: Phase }

interface FunctionRule extends Match {
  readonly fn: RegExp
  /** Applies in `source` roots to a file whose `<package>/src/…` path matches. */
  readonly source?: RegExp
  /** Applies in `built` and `self` roots to a chunk whose path matches. */
  readonly built?: RegExp
}

/**
 * Function-level rules, taken before a file's or chunk's own phase. `below` is the phase a sample
 * has when a frame that isn't the runner's is under this one: the user's code that core called, or
 * the module top level the loader evaluated.
 */
const TRANSFORM_FUNCTIONS = [
  'transform',
  'transformOxc',
  'rewriteModule',
  'toModuleRunner',
  'moduleFacts',
] as const
const RESOLVE_FUNCTIONS = ['resolveDirect', 'resolveWith'] as const
const ENVIRONMENT_FUNCTIONS = [
  'createFileProcess',
  'populateGlobal',
  'prepareEnvironment',
  'importEnvironment',
] as const
const MESSAGING_FUNCTIONS = [
  'createPacker',
  'createConsoleCapture',
  'processLink',
  'messagePortLink',
] as const
// V8's profile names core's frame by its binding (`callUser`), a stack's text by `USER_CALL_FRAME`.
const USER_CALL_FUNCTIONS = [USER_CALL_FRAME, 'callUser'] as const
// The loader runs a module's top level: async in `run`, sync in `#evaluateSync`.
const EVALUATE_FUNCTIONS = ['run', 'evaluateSync'] as const

/** `^(?:a|b)$`: names are plain identifiers, so they need no escaping. */
const named = (names: readonly string[], prefix = ''): RegExp =>
  new RegExp(`^${prefix}(?:${names.join('|')})$`)

const FUNCTION_RULES: readonly FunctionRule[] = [
  // Core calls everything a file registered through one named frame (`USER_CALL_FRAME`).
  {
    fn: named(USER_CALL_FUNCTIONS),
    phase: 'test-runtime',
    below: 'test-bodies',
    source: /^core\/src\//,
    built: /./,
  },
  {
    fn: named(EVALUATE_FUNCTIONS, '#?'),
    phase: 'module-load',
    below: 'module-evaluate',
    source: /^loader\/src\/internal\/registry\.ts$/,
    built: /^loading\.js$/,
  },
  // A built `loading.js` holds the transform, the resolver and the loader: their entry points.
  { fn: named(TRANSFORM_FUNCTIONS), phase: 'transform', built: /^loading\.js$/ },
  { fn: named(RESOLVE_FUNCTIONS), phase: 'resolve', built: /^loading\.js$/ },
  // `shared.js` holds the engine, the environments' shared code and the worker's runtime.
  { fn: named(ENVIRONMENT_FUNCTIONS), phase: 'environment', built: /./ },
  { fn: named(MESSAGING_FUNCTIONS), phase: 'messaging', built: /./ },
]

/** Source files whose phase isn't their package's, first match wins. */
const SOURCE_PATHS: readonly (readonly [RegExp, Phase])[] = [
  [/^orchestrator\/src\/worker\/(?:packer|console|stdio|bootstrap|start)\.ts$/, 'messaging'],
  [
    /^orchestrator\/src\/worker\/internal\/runtime\/(?:environment|external-probe)\.ts$/,
    'environment',
  ],
  [/^orchestrator\/src\/worker\//, 'test-runtime'],
  [/^orchestrator\/src\/transport\//, 'messaging'],
  [/^orchestrator\/src\/dispatch\.ts$/, 'reporting'],
  [/^provino\/src\/internal\/(?:engine\/|runtime)/, 'test-runtime'],
  // The dialects' worker side: the runtime (with its vendored matchers), the `each` tables and the
  // policy behaviours, which the built `shared.js` and `worker/policy-behaviours.js` hold.
  [/^dialect-[^/]+\/src\/(?:runtime|each|vendor)\//, 'test-runtime'],
  [/^dialect-[^/]+\/src\/(?:expect-policy|mock-policy|jest-require)\.ts$/, 'test-runtime'],
  [/^provino\/src\/(?:globals-native\/|globals\.ts$)/, 'test-runtime'],
]

const PACKAGE_PHASES: Readonly<Record<string, Phase>> = {
  transform: 'transform',
  resolver: 'resolve',
  loader: 'module-load',
  'env-node': 'environment',
  'env-jsdom': 'environment',
  'env-happy-dom': 'environment',
  'env-shared': 'environment',
  core: 'test-runtime',
  expect: 'test-runtime',
  mock: 'test-runtime',
  lazy: 'test-runtime',
  timers: 'test-runtime',
  snapshot: 'test-runtime',
  api: 'test-runtime',
  rpc: 'messaging',
  reporters: 'reporting',
}

/** The phase of a `<package>/src/<file>` path: a file's own rule, else its package's. */
function sourcePhase(file: string): Phase | undefined {
  for (const [pattern, phase] of SOURCE_PATHS) {
    if (pattern.test(file)) return phase
  }
  return PACKAGE_PHASES[file.slice(0, file.indexOf('/'))]
}

/**
 * A built chunk's phase, first match wins. `loading.js` and `shared.js` each hold several packages
 * (the second is also where the engine is), so their phase is a default that a function rule of
 * the same chunk further out on the stack overrides.
 */
const CHUNKS: readonly (readonly [RegExp, Phase, weak: boolean])[] = [
  [/^loading\.js$/, 'module-load', true],
  [/^(?:transform-vite\.js|worker\/vite-host\.js)$/, 'transform', false],
  [/^(?:worker\/vite-alias\.js|internal\/resolver\.js)$/, 'resolve', false],
  [
    /^(?:worker\/env-(?:node|jsdom)\.js|internal\/env-node\.js|environment\.js)$/,
    'environment',
    false,
  ],
  [/^worker\/bootstrap\.js$/, 'messaging', false],
  [/^(?:reporting|reporters|live2?|html2?)\.js$/, 'reporting', false],
  [
    /^(?:shared\.js|runtime\.js|lazy-api\.js|globals(?:-native)?\.js|worker\/(?:main|api|expect-table|snapshot-.*|policy-behaviours)\.js|internal\/(?:jest|vitest)-runtime\.js)$/,
    'test-runtime',
    true,
  ],
]

interface Found extends Match {
  readonly weak: boolean
}

/**
 * What a runner-owned frame no rule places counts to: the coordinator's own code in the coordinator
 * process, and nothing known in a worker, where it could be worker-side code a rule is missing.
 */
function unplaced(worker: boolean): Found {
  return { phase: worker ? 'unattributed' : 'coordinator', weak: false }
}

function ruleFor(owned: OwnedFrame, roots: PhaseRoots, worker: boolean): Found {
  const source = roots.kind === 'source'
  for (const rule of FUNCTION_RULES) {
    if (!rule.fn.test(owned.fn)) continue
    const where = source ? rule.source : rule.built
    if (where?.test(owned.where) === true) {
      return {
        phase: rule.phase,
        ...(rule.below === undefined ? {} : { below: rule.below }),
        weak: false,
      }
    }
  }
  if (source) {
    const phase = sourcePhase(owned.where)
    return phase === undefined ? unplaced(worker) : { phase, weak: false }
  }
  // The bundle's region comment says which package's code the frame is: the source rules place it
  // as they would in a source run, so a chunk that holds several packages needs no function list.
  const chunk = CHUNKS.find(([pattern]) => pattern.test(owned.where))
  if (owned.source !== undefined) {
    // The chunk's weakness stays: a function rule further out in a chunk that holds several
    // packages still decides, as it did before the regions were read.
    const phase = sourcePhase(owned.source)
    if (phase !== undefined) return { phase, weak: chunk?.[2] ?? false }
  }
  if (chunk !== undefined) return { phase: chunk[1], weak: chunk[2] }
  return unplaced(worker)
}

/**
 * What a sample's stack counts to: its phase, and the structural rows it is inside.
 * @public
 */
export interface Classified {
  readonly phase: Phase
  readonly structural: readonly Structural[]
}

// A Map: a frame named `toString` or `constructor` is not one of these.
const SPECIAL: ReadonlyMap<string, Phase> = new Map<string, Phase>([
  ['(garbage collector)', 'gc'],
  ['(program)', 'program'],
  ['(idle)', 'idle'],
])

const FILE_RUN_FUNCTION = 'runFile'
const START_FUNCTION = 'startWorker'
// The loader's graph walks; the one function that builds a module's record (it reads, transforms or
// takes the cached transform, and resolves); the transform cache's read (a method named `get`, so
// held to its file); the environments' making of a file's context.
const LINK_FUNCTIONS = ['linkAsync', 'linkSync', 'linkInlinedExternal', 'relinkInlined'] as const
const RECORD_FUNCTIONS = ['recordFor'] as const
const CONTEXT_FUNCTIONS = ['setUpContext', 'createDom'] as const
const TRANSFORM_CACHE_FILE = /^transform\/src\/cache\/store\.ts$/

/**
 * The loading rows' rules, which a bundle can defeat: a function name the bundler renames, or (the
 * transform cache's read) a region comment it stops writing. `structuralRuleNotes` checks each
 * against a packed build.
 * @public
 */
export const LOADING_RULES: readonly {
  readonly row: Structural
  readonly functions: readonly string[]
  readonly source?: RegExp
}[] = [
  { row: 'link', functions: LINK_FUNCTIONS },
  { row: 'record-build', functions: RECORD_FUNCTIONS },
  { row: 'transform-cache-read', functions: ['get'], source: TRANSFORM_CACHE_FILE },
  { row: 'context-create', functions: CONTEXT_FUNCTIONS },
]

const STRUCTURAL_FUNCTIONS: readonly (readonly [RegExp, Structural, file?: RegExp])[] = [
  [/^createFileProcess$/, 'process-copy'],
  [/^fileRegistry$/, 'file-registry'],
  [/^(?:wrapperScript|runWrapper)$/, 'wrapper-compile'],
  [named(LINK_FUNCTIONS), 'link'],
  [named(RECORD_FUNCTIONS), 'record-build'],
  [/^get$/, 'transform-cache-read', TRANSFORM_CACHE_FILE],
  [named(CONTEXT_FUNCTIONS), 'context-create'],
]

// The structural rows a runner-owned frame's function names, once per frame and roots: a frame is
// shared by every sample under its call-tree node.
const STRUCTURAL_NAMES = new WeakMap<PhaseRoots, WeakMap<CpuFrame, readonly Structural[]>>()

function structuralNamesOf(
  frame: CpuFrame,
  owned: OwnedFrame,
  roots: PhaseRoots,
): readonly Structural[] {
  let frames = STRUCTURAL_NAMES.get(roots)
  if (frames === undefined) {
    frames = new WeakMap()
    STRUCTURAL_NAMES.set(roots, frames)
  }
  const known = frames.get(frame)
  if (known !== undefined) return known
  const names = STRUCTURAL_FUNCTIONS.filter(
    ([pattern, , file]) =>
      pattern.test(owned.fn) && (file === undefined || file.test(owned.source ?? owned.where)),
  ).map(([, name]) => name)
  frames.set(frame, names)
  return names
}

/**
 * Every function name the rules above read, which a test holds to the packages' sources: a rename
 * there silently moves samples to `unattributed` or `coordinator`.
 * @public
 */
export const RULE_FUNCTIONS: readonly string[] = [
  ...USER_CALL_FUNCTIONS,
  ...EVALUATE_FUNCTIONS,
  ...TRANSFORM_FUNCTIONS,
  ...RESOLVE_FUNCTIONS,
  ...ENVIRONMENT_FUNCTIONS,
  ...MESSAGING_FUNCTIONS,
  'fileRegistry',
  'wrapperScript',
  'runWrapper',
  ...LINK_FUNCTIONS,
  ...RECORD_FUNCTIONS,
  ...CONTEXT_FUNCTIONS,
  FILE_RUN_FUNCTION,
  START_FUNCTION,
]

/**
 * The bin's `cli` file, which a coordinator's profile has a frame of.
 * @public
 */
export const COORDINATOR_FILE: RegExp = /^(?:provino\/src\/cli\.ts|cli\.js)$/

/**
 * The worker's bootstrap file, which a forked or threaded worker's profile has a frame of.
 * @public
 */
export const BOOTSTRAP_FILE: RegExp =
  /^(?:orchestrator\/src\/worker\/bootstrap\.ts|worker\/bootstrap\.js)$/

/**
 * The worker side's own files, which a worker's profile has a frame of: the bootstrap a forked or
 * threaded worker starts from, and the worker entry with the runtime it holds. A run in band (an
 * `inline` pool, or `provino jest` running its files in band) imports the entry straight into the
 * coordinator's process, so its profile has no bootstrap frame, only these.
 * @public
 */
export const WORKER_FILE: RegExp =
  /^(?:orchestrator\/src\/worker\/.+\.ts|worker\/(?:bootstrap|main)\.js)$/

// The coordinator's own code, where its `runFile` (the run's dispatch of one file to a worker) is:
// a source file of the orchestrator outside `worker/`, or the built chunk that holds them.
const COORDINATOR_CODE = /^(?:orchestrator\/src\/(?!worker\/)|coordinator\.js$)/

/**
 * Whether a frame is the worker runtime running a test file (`runFile`): the end of a worker's
 * start. The coordinator's `runFile`, which an in-band process holds beside the worker's, is not.
 * @public
 */
export function isFileRun(frame: CpuFrame, roots: PhaseRoots): boolean {
  const owned = ownedOf(frame, roots)
  if (owned?.fn !== FILE_RUN_FUNCTION) return false
  return !COORDINATOR_CODE.test(owned.where)
}

/**
 * Whether a frame is one of the worker side's own files (`WORKER_FILE`): what tells a worker's
 * start in a process that also holds the coordinator.
 * @public
 */
export function isWorkerFrame(frame: CpuFrame, roots: PhaseRoots): boolean {
  const owned = ownedOf(frame, roots)
  return owned !== undefined && WORKER_FILE.test(owned.where)
}

/**
 * The phase of one sample: the phase of the innermost runner-owned frame on its stack (`stack` is
 * innermost first). Frames under it, whether user code, third-party code, `node:` internals or V8
 * natives, count to that frame, except where its rule names a `below` phase. A frame that only a
 * chunk's default places (`weak`) gives way to a function rule of the same chunk further out.
 * `inStartWindow` is true for a sample taken before the worker's first file ran: it counts to
 * `worker-start` and nowhere else. `worker` is true in a worker process, where a runner-owned
 * frame no rule places is `unattributed`, not `coordinator`.
 * @public
 */
export function classifySample(
  stack: readonly CpuFrame[],
  roots: PhaseRoots,
  options?: { readonly inStartWindow?: boolean; readonly worker?: boolean },
): Classified {
  const inWindow = options?.inStartWindow === true
  const inWorker = options?.worker === true
  const special = SPECIAL.get(stack[0]?.functionName ?? '')
  const owned = stack.map((frame) => ownedOf(frame, roots))
  const structural = new Set<Structural>()
  for (const [depth, frame] of owned.entries()) {
    const raw = stack[depth]
    if (frame === undefined || raw === undefined) continue
    for (const name of structuralNamesOf(raw, frame, roots)) structural.add(name)
    if (inWindow && (BOOTSTRAP_FILE.test(frame.where) || frame.fn === START_FUNCTION)) {
      structural.add('fork-start')
    }
  }
  const sorted = STRUCTURAL.filter((name) => structural.has(name))
  if (special !== undefined) return { phase: special, structural: sorted }
  if (inWindow) return { phase: 'worker-start', structural: sorted }

  let weak: { readonly phase: Phase; readonly where: string } | undefined
  // A frame that isn't the runner's between the sample and the one being read: user or
  // third-party code.
  let userInner = false
  for (let depth = 0; depth < owned.length; depth++) {
    const frame = owned[depth]
    if (frame === undefined) {
      userInner = true
      continue
    }
    if (weak !== undefined && frame.where !== weak.where) break
    const found = ruleFor(frame, roots, inWorker)
    if (found.weak) {
      weak ??= { phase: found.phase, where: frame.where }
      continue
    }
    const phase = found.below !== undefined && userInner ? found.below : found.phase
    return { phase, structural: sorted }
  }
  return { phase: weak?.phase ?? 'unattributed', structural: sorted }
}
