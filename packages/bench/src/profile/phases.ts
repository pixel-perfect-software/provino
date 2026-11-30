import { fileURLToPath } from 'node:url'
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
 * The structural differences from Jest that get a row of their own. A sample can count to one of
 * these and to its phase: they say how much of a phase one named function accounts for.
 * @public
 */
export const STRUCTURAL = [
  'fork-start',
  'process-copy',
  'file-registry',
  'wrapper-compile',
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
 * the code under test.
 * @public
 */
export interface PhaseRoots {
  readonly kind: 'source' | 'built' | 'self'
  readonly root: string
}

/**
 * A runner-owned frame: where it is (`<package>/src/<file>` in source, the file's path inside
 * `dist` otherwise) and its function's name, without a class prefix or a bundler's `$1` suffix.
 * @public
 */
export interface OwnedFrame {
  readonly where: string
  readonly fn: string
}

function pathOf(url: string): string | undefined {
  if (url.startsWith('file:')) {
    try {
      return fileURLToPath(url)
    } catch {
      return undefined
    }
  }
  return url.startsWith('/') ? url : undefined
}

function insideOf(path: string, root: string): string | undefined {
  const prefix = root.endsWith('/') ? root : `${root}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined
}

/** A function's name as the rules read it: no `Class.` prefix, no `$1` suffix a bundler added. */
function plainName(name: string): string {
  return name.slice(name.lastIndexOf('.') + 1).replace(/\$\d+$/, '')
}

/**
 * The runner-owned view of a frame, or `undefined` for code that isn't the runner's (user code,
 * third-party code, `node:` internals, V8's natives).
 * @public
 */
export function ownedOf(frame: CpuFrame, roots: PhaseRoots): OwnedFrame | undefined {
  const path = pathOf(frame.url)
  if (path === undefined) return undefined
  const inside = insideOf(path, roots.root)
  if (inside === undefined) return undefined
  if (roots.kind === 'source') {
    // `<package>/src/…` only: a generated suite under `bench/.suites` is not the runner's.
    if (!/^[^/]+\/src\//.test(inside)) return undefined
  } else if (inside.includes('node_modules/')) {
    return undefined
  }
  return { where: inside, fn: plainName(frame.functionName) }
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
const FUNCTION_RULES: readonly FunctionRule[] = [
  // Core calls everything a file registered through one named frame (`USER_CALL_FRAME`).
  {
    // V8's profile names the frame by the binding (`callUser`), a stack's text by `USER_CALL_FRAME`.
    fn: /^(?:provinoUserCall|callUser)$/,
    phase: 'test-runtime',
    below: 'test-bodies',
    source: /^core\/src\//,
    built: /./,
  },
  // The loader runs a module's top level: async in `run`, sync in `#evaluateSync`.
  {
    fn: /^(?:run|#?evaluateSync)$/,
    phase: 'module-load',
    below: 'module-evaluate',
    source: /^loader\/src\/internal\/registry\.ts$/,
    built: /^loading\.js$/,
  },
  // A built `loading.js` holds the transform, the resolver and the loader: their entry points.
  {
    fn: /^(?:transform|transformOxc|rewriteModule|toModuleRunner|moduleFacts)$/,
    phase: 'transform',
    built: /^loading\.js$/,
  },
  { fn: /^resolve(?:Direct|With)$/, phase: 'resolve', built: /^loading\.js$/ },
  // `shared.js` holds the engine, the environments' shared code and the worker's runtime.
  {
    fn: /^(?:createFileProcess|populateGlobal|prepareEnvironment|importEnvironment)$/,
    phase: 'environment',
    built: /./,
  },
  {
    fn: /^(?:createPacker|createConsoleCapture|processLink|messagePortLink)$/,
    phase: 'messaging',
    built: /./,
  },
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
    for (const [pattern, phase] of SOURCE_PATHS) {
      if (pattern.test(owned.where)) return { phase, weak: false }
    }
    const phase = PACKAGE_PHASES[owned.where.slice(0, owned.where.indexOf('/'))]
    return phase === undefined ? unplaced(worker) : { phase, weak: false }
  }
  for (const [pattern, phase, weak] of CHUNKS) {
    if (pattern.test(owned.where)) return { phase, weak }
  }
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

const SPECIAL: Readonly<Record<string, Phase>> = {
  '(garbage collector)': 'gc',
  '(program)': 'program',
  '(idle)': 'idle',
}

const STRUCTURAL_FUNCTIONS: readonly (readonly [RegExp, Structural])[] = [
  [/^createFileProcess$/, 'process-copy'],
  [/^fileRegistry$/, 'file-registry'],
  [/^(?:wrapperScript|runWrapper)$/, 'wrapper-compile'],
]

const BOOTSTRAP = /^(?:orchestrator\/src\/worker\/bootstrap\.ts|worker\/bootstrap\.js)$/

/**
 * Whether a frame is the worker runtime running a test file (`runFile`): the end of a worker's
 * start.
 * @public
 */
export function isFileRun(frame: CpuFrame, roots: PhaseRoots): boolean {
  return ownedOf(frame, roots)?.fn === 'runFile'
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
  const special = SPECIAL[stack[0]?.functionName ?? '']
  const owned = stack.map((frame) => ownedOf(frame, roots))
  const structural = new Set<Structural>()
  for (const frame of owned) {
    if (frame === undefined) continue
    for (const [pattern, name] of STRUCTURAL_FUNCTIONS) {
      if (pattern.test(frame.fn)) structural.add(name)
    }
    if (inWindow && (BOOTSTRAP.test(frame.where) || frame.fn === 'startWorker')) {
      structural.add('fork-start')
    }
  }
  const sorted = STRUCTURAL.filter((name) => structural.has(name))
  if (special !== undefined) return { phase: special, structural: sorted }
  if (inWindow) return { phase: 'worker-start', structural: sorted }

  let weak: { readonly phase: Phase; readonly where: string } | undefined
  for (let depth = 0; depth < owned.length; depth++) {
    const frame = owned[depth]
    if (frame === undefined) continue
    if (weak !== undefined && frame.where !== weak.where) break
    const found = ruleFor(frame, roots, inWorker)
    if (found.weak) {
      weak ??= { phase: found.phase, where: frame.where }
      continue
    }
    // A frame that isn't the runner's between the sample and this one: user or third-party code.
    const userBelow = owned.slice(0, depth).some((inner) => inner === undefined)
    const phase = found.below !== undefined && userBelow ? found.below : found.phase
    return { phase, structural: sorted }
  }
  return { phase: weak?.phase ?? 'unattributed', structural: sorted }
}
