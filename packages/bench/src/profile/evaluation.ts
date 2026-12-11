// Module evaluation, read the same way for both runners: which samples are a module's evaluation
// (the rule), and which package's code the runner entered for each. The rule is chosen once for a
// run, beside its phase roots, and `evaluatedEntry` is the one place a sample is judged by it.
import type { CpuFrame } from './cpuprofile.ts'
import { ownedOf, type Phase, type PhaseRoots, pathOf } from './phases.ts'

/**
 * Which samples are a module's evaluation. `runner-phases`: Provino's `module-evaluate` phase (the
 * code a module's top level runs, under the loader's evaluation), in its workers. `jest-runtime`: a
 * sample whose innermost frame of Jest's own packages is `jest-runtime`'s (a module's top level, or
 * a mock factory, that Jest's module registry runs, and the registry's own work around it).
 * @public
 */
export type EvaluationRule = 'runner-phases' | 'jest-runtime'

/**
 * The rule a run is read by: Provino's phases when it has phase roots, Jest's `jest-runtime` for
 * Jest, else none.
 * @public
 */
export function evaluationRuleFor(
  runner: 'provino' | 'jest' | 'other',
  roots: PhaseRoots | undefined,
): EvaluationRule | undefined {
  if (roots !== undefined) return 'runner-phases'
  return runner === 'jest' ? 'jest-runtime' : undefined
}

/**
 * The row of an evaluation sample with no code but the runner's (and Node's and V8's) on its
 * stack: the runner's own evaluation work. Both rules keep it, so their totals compare.
 * @public
 */
export const NO_USER_FRAME = 'runner (no user frame)'

/**
 * The package a `node_modules` path is in (`@scope/name` or `name`, after the last
 * `/node_modules/`), else `undefined`.
 * @public
 */
export function packageInPath(path: string): string | undefined {
  const modules = path.lastIndexOf('/node_modules/')
  if (modules < 0) return undefined
  const rest = path.slice(modules + '/node_modules/'.length).split('/')
  return rest.slice(0, rest[0]?.startsWith('@') === true ? 2 : 1).join('/')
}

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

// The Jest package of a frame (`null` for none), once per frame: a frame object is shared by every
// sample under its call-tree node, so a deep stack is looked up once, not once per sample.
const jestPackages = new WeakMap<CpuFrame, string | null>()

function jestPackageOf(frame: CpuFrame): string | null {
  const known = jestPackages.get(frame)
  if (known !== undefined) return known
  const path = pathOf(frame.url)
  const name = path === undefined ? undefined : packageInPath(path)
  const found =
    name !== undefined && (JEST_PACKAGES.has(name) || name.startsWith('@jest/')) ? name : null
  jestPackages.set(frame, found)
  return found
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

/**
 * One sample under `rule`: `undefined` when it is not a module's evaluation, else the frame where
 * the runner entered code that is not its own (`entry`, which names the row's package), or no
 * entry when only the runner's, Node's and V8's code is on the stack (`NO_USER_FRAME`'s row).
 * `stack` is innermost first; `phase` is the sample's phase under `roots` (Provino's rule only);
 * `worker` says the sample is a worker's (Provino reads evaluation in its workers only).
 * @public
 */
export function evaluatedEntry(
  rule: EvaluationRule,
  sample: {
    readonly stack: readonly CpuFrame[]
    readonly phase: Phase | undefined
    readonly worker: boolean
  },
  roots: PhaseRoots | undefined,
): { readonly entry: CpuFrame | undefined } | undefined {
  if (rule === 'runner-phases') {
    if (roots === undefined || !sample.worker || sample.phase !== 'module-evaluate')
      return undefined
    return entryOf(sample.stack, (frame) => ownedOf(frame, roots) !== undefined)
  }
  const { entry, runner } = entryOf(sample.stack, (frame) => jestPackageOf(frame) !== null)
  if (runner === undefined || jestPackageOf(runner) !== 'jest-runtime') return undefined
  return { entry }
}
