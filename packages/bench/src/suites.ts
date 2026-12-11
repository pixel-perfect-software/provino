import { type Dirent, existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type RunnerPackage, resolveRunnerPackage } from '@provino/harness'
import type { BenchSubject, IsolationMode, RunnerId } from '@provino/types'
import { BenchError } from './errors.ts'
import { APP_TESTS_PER_FILE, appFiles } from './generators/app.ts'
import {
  bigRecords,
  ISOLATE_HEAVY_FILES,
  ISOLATE_HEAVY_TESTS_PER_FILE,
  isolateHeavyFiles,
} from './generators/isolate-heavy.ts'
import { JSDOM_TESTS_PER_FILE, jsdomFiles } from './generators/jsdom.ts'
import { MOCK_HEAVY_TESTS_PER_FILE, mockHeavyFiles } from './generators/mock-heavy.ts'
import {
  FLAVOUR_DIR,
  FLAVOURS,
  type Flavour,
  type GeneratedFile,
  MAX_SUITE_FILES,
  NATIVE_CONFIG,
  PROVINO_CONFIG,
  type ProvinoIsolation,
} from './generators/render.ts'
import type { BenchSubjectSpec, CacheDir, CacheKind } from './run-bench.ts'

/**
 * The bench package's directory.
 * @public
 */
export const PACKAGE_DIR: string = fileURLToPath(new URL('..', import.meta.url))

/**
 * The repository root.
 */
const REPO_ROOT: string = fileURLToPath(new URL('../../..', import.meta.url))

/**
 * Where suites are generated (gitignored).
 */
const SUITES_DIR: string = join(PACKAGE_DIR, '.suites')

/**
 * Where bench records are written by default (gitignored).
 * @public
 */
export const RESULTS_DIR: string = join(PACKAGE_DIR, '.results')

/**
 * Where the bench reads and writes: the repository (for the commit and the reproducible commands),
 * where suites are generated, and where records go.
 * @public
 */
export interface BenchPaths {
  readonly repoRoot: string
  readonly suitesRoot: string
  readonly resultsDir: string
}

/**
 * The real locations: this repository, `.suites/` and `.results/` in the bench package.
 * @public
 */
export const DEFAULT_PATHS: BenchPaths = {
  repoRoot: REPO_ROOT,
  suitesRoot: SUITES_DIR,
  resultsDir: RESULTS_DIR,
}

/**
 * The shapes of synthetic suite.
 * @public
 */
export type SuiteKind = 'app' | 'mock-heavy' | 'isolate-heavy' | 'jsdom'

/**
 * A parsed suite name and what it generates.
 * @public
 */
export interface SuiteSpec {
  /** The name as typed, e.g. `app-500`. */
  readonly name: string
  readonly kind: SuiteKind
  readonly files: number
  readonly testsPerFile: number
}

/**
 * The suites that take a file count (`app-N`, `mock-heavy-N`, `jsdom-N`): the tests in each
 * file and the generator of a flavour's files. One row each drives the name parser and
 * `buildSuite`.
 */
const COUNTED_SUITES: Readonly<
  Record<
    Exclude<SuiteKind, 'isolate-heavy'>,
    {
      readonly testsPerFile: number
      readonly files: (suite: string, count: number, flavour: Flavour) => readonly GeneratedFile[]
    }
  >
> = {
  app: { testsPerFile: APP_TESTS_PER_FILE, files: appFiles },
  'mock-heavy': { testsPerFile: MOCK_HEAVY_TESTS_PER_FILE, files: mockHeavyFiles },
  jsdom: { testsPerFile: JSDOM_TESTS_PER_FILE, files: jsdomFiles },
}

const COUNTED_KINDS = Object.keys(COUNTED_SUITES) as (keyof typeof COUNTED_SUITES)[]
const COUNTED_NAME = new RegExp(`^(${COUNTED_KINDS.join('|')})-([1-9]\\d*)$`)

/**
 * Parses `app-N`, `mock-heavy-N`, `jsdom-N` (N from 1 up to `MAX_SUITE_FILES`) or `isolate-heavy`.
 * @public
 */
export function parseSuiteName(name: string): SuiteSpec {
  if (name === 'isolate-heavy') {
    return {
      name,
      kind: 'isolate-heavy',
      files: ISOLATE_HEAVY_FILES,
      testsPerFile: ISOLATE_HEAVY_TESTS_PER_FILE,
    }
  }
  const match = COUNTED_NAME.exec(name)
  const kind = COUNTED_KINDS.find((candidate) => candidate === match?.[1])
  const files = Number(match?.[2])
  if (kind !== undefined && files <= MAX_SUITE_FILES) {
    return { name, kind, files, testsPerFile: COUNTED_SUITES[kind].testsPerFile }
  }
  throw new BenchError(
    'BENCH_UNKNOWN_SUITE',
    `unknown suite ${JSON.stringify(name)}; expected app-N, mock-heavy-N, jsdom-N (N 1 to ${MAX_SUITE_FILES}) or isolate-heavy`,
  )
}

/**
 * How many tests a suite holds, which every runner must report.
 * @public
 */
export function expectedTests(spec: SuiteSpec): number {
  return spec.files * spec.testsPerFile
}

/**
 * Every file of a suite, the `jest/`, `vitest/` and `native/` trees, as pure data.
 * @public
 */
export function buildSuite(spec: SuiteSpec): readonly GeneratedFile[] {
  if (spec.kind === 'isolate-heavy') {
    const records = bigRecords()
    return FLAVOURS.flatMap((flavour) => isolateHeavyFiles(spec.name, flavour, records))
  }
  const { files } = COUNTED_SUITES[spec.kind]
  return FLAVOURS.flatMap((flavour) => files(spec.name, spec.files, flavour))
}

/**
 * The directory of a suite.
 * @public
 */
export function suiteDir(spec: SuiteSpec, root: string = SUITES_DIR): string {
  return join(root, spec.name)
}

/**
 * What `writeSuite` did.
 * @public
 */
export interface WriteSummary {
  readonly dir: string
  readonly written: number
  readonly unchanged: number
  readonly removed: number
}

/**
 * The line that says what `writeSuite` did.
 * @public
 */
export function describeWrite(spec: SuiteSpec, summary: WriteSummary): string {
  return `${spec.name}: ${summary.written} files written, ${summary.unchanged} unchanged, ${summary.removed} removed in ${summary.dir}`
}

async function listFiles(dir: string): Promise<string[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true, recursive: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

async function inBatches<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const size = 64
  for (let start = 0; start < items.length; start += size) {
    await Promise.all(items.slice(start, start + size).map(work))
  }
}

/**
 * Generates a suite into `<root>/<name>/`, idempotently: files with the right bytes are left
 * alone (so their mtimes and the runners' caches stay valid), changed files are rewritten, and
 * stale files in the `jest/`, `vitest/` and `native/` trees are removed. `.cache/`, everything else in the
 * suite directory and anything under a `node_modules` directory inside those trees (Provino's
 * results cache, `jest/node_modules/.cache/provino/`) is untouched.
 * @public
 */
export async function writeSuite(spec: SuiteSpec, root?: string): Promise<WriteSummary> {
  const dir = suiteDir(spec, root)
  const files = buildSuite(spec)
  const wanted = new Set<string>()
  for (const file of files) {
    if (isAbsolute(file.path) || normalize(file.path).startsWith('..')) {
      throw new RangeError(`generated path escapes the suite: ${file.path}`)
    }
    wanted.add(join(dir, file.path))
  }

  let removed = 0
  for (const flavour of FLAVOURS) {
    const tree = join(dir, FLAVOUR_DIR[flavour])
    for (const existing of await listFiles(tree)) {
      if (wanted.has(existing)) continue
      // Not ours: Provino's results cache lives under node_modules/.cache, and so will T3.6's
      // transform cache.
      if (relative(tree, existing).split(sep).includes('node_modules')) continue
      await rm(existing, { force: true })
      removed += 1
    }
  }

  let written = 0
  let unchanged = 0
  await inBatches(files, async (file) => {
    const target = join(dir, file.path)
    const bytes = Buffer.from(file.contents, 'utf8')
    try {
      if ((await readFile(target)).equals(bytes)) {
        unchanged += 1
        return
      }
    } catch {
      // not there yet
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes)
    written += 1
  })
  return { dir, written, unchanged, removed }
}

/**
 * The runners a suite can be checked and benchmarked under. `provino` is the `provino` bin, run on
 * the suite's `jest/` tree; `provino-native` is the same bin on the suite's `native/` tree, which
 * uses Provino's own API (`import { test } from 'provino'`); `provino-vitest` is the same bin as `provino vitest run` on the suite's
 * `vitest/` tree, which `check` runs and nothing times (B25).
 * @public
 */
export type RunnerName = 'jest' | 'vitest' | 'provino' | 'provino-native' | 'provino-vitest'

/**
 * The runners, in the order a bench lists them.
 * @public
 */
export const RUNNERS: readonly RunnerName[] = [
  'jest',
  'vitest',
  'provino',
  'provino-native',
  'provino-vitest',
]

/**
 * The runners a timed run takes: every runner but `provino-vitest`, which `check` alone runs until
 * `provino vitest` is measured (B25 times nothing, D160).
 * @public
 */
export type TimedRunnerName = Exclude<RunnerName, 'provino-vitest'>

/**
 * The timed runners, in the order a bench lists them.
 * @public
 */
export const TIMED_RUNNERS: readonly TimedRunnerName[] = [
  'jest',
  'vitest',
  'provino',
  'provino-native',
]

/**
 * The runners that run the `provino` bin on a suite's `jest/` or `native/` tree, at an isolation
 * tier each.
 * @public
 */
export const PROVINO_RUNNERS = ['provino', 'provino-native'] as const

/**
 * One of the runners that run the `provino` bin on a tiered tree.
 * @public
 */
export type ProvinoRunner = (typeof PROVINO_RUNNERS)[number]

/**
 * Whether a runner is one of `PROVINO_RUNNERS`.
 * @public
 */
export function isProvinoRunner(runner: RunnerName): runner is ProvinoRunner {
  return PROVINO_RUNNERS.some((candidate) => candidate === runner)
}

/**
 * The worker pools a Provino run can be asked for (`--pool`): every pool but `inline`.
 * @public
 */
export const BENCH_POOLS: readonly ['forks', 'threads'] = ['forks', 'threads']

/**
 * One of them.
 * @public
 */
export type BenchPool = (typeof BENCH_POOLS)[number]

/**
 * One subject to plan: a runner, and for a Provino runner the isolation tier and pool to run it at
 * (`undefined` is the default: `registry` and the config's pool).
 * @public
 */
export interface RunnerVariant {
  readonly runner: RunnerName
  readonly isolation?: ProvinoIsolation
  readonly pool?: BenchPool
}

/**
 * The subjects of `--runner`, `--isolation` and `--pool`: Jest and Vitest once each, and each
 * Provino runner once for every isolation tier and pool asked for (the product of the two lists; an
 * empty list is the default), so one interleaved run can hold `none` beside `registry` or
 * `threads` beside `forks`.
 * @public
 */
export function expandVariants(
  runners: readonly RunnerName[],
  isolations: readonly ProvinoIsolation[],
  pools: readonly BenchPool[],
): readonly RunnerVariant[] {
  return runners.flatMap((runner): RunnerVariant[] => {
    if (!isProvinoRunner(runner)) return [{ runner }]
    return (isolations.length === 0 ? [undefined] : isolations).flatMap((isolation) =>
      (pools.length === 0 ? [undefined] : pools).map((pool) => ({
        runner,
        ...(isolation === undefined ? {} : { isolation }),
        ...(pool === undefined ? {} : { pool }),
      })),
    )
  })
}

/**
 * Plans one variant: `planRunner` with the variant's tier and pool, when it chose any.
 * @public
 */
export function planVariant(
  spec: SuiteSpec,
  variant: RunnerVariant,
  options?: Omit<NonNullable<Parameters<typeof planRunner>[2]>, 'isolation' | 'pool'>,
): RunnerPlan {
  const { runner, ...choice } = variant
  return planRunner(spec, runner, { ...options, ...choice })
}

/**
 * A variant's name for a progress or check line: the runner, then its chosen tier and pool.
 * @public
 */
export function variantName(variant: RunnerVariant): string {
  const chosen = [variant.isolation, variant.pool].filter((part) => part !== undefined)
  return chosen.length === 0 ? variant.runner : `${variant.runner} (${chosen.join(', ')})`
}

/**
 * Which Provino bin a plan runs: `source` is `src/cli.ts` under `--conditions=provino-source` (it
 * needs no build), `built` is `dist/cli.js` with no source condition, the program a user runs.
 * Jest and Vitest ignore it.
 * @public
 */
export type BinKind = 'source' | 'built'

/**
 * The bin kinds, in the order the usage text lists them.
 * @public
 */
export const BIN_KINDS: readonly BinKind[] = ['source', 'built']

const BUILT_BIN = join('dist', 'cli.js')

/** What every runner of the `provino` package shares: its bin, from source, and its cache kind. */
const PROVINO_BIN = {
  package: 'provino',
  nodeArgs: ['--conditions=provino-source'],
  cacheKind: 'provino',
} as const

/**
 * How each runner is started: the tree under the suite it runs in, the Node arguments before its
 * bin, its config file (or one per isolation tier, for a Provino runner that has tiers), the
 * arguments before `--config <config>`, and the kind of its own cache directory. Provino runs the
 * Jest tree with the Jest dialect, from source (`provino-source`), and keeps its results cache under
 * that tree's `node_modules` (`<tree>/node_modules/.cache/provino`).
 */
const RUNNER_SETUP: Readonly<
  Record<
    RunnerName,
    {
      /** The tree it runs in under the suite; the runner's own name when left out. */
      readonly tree?: string
      /** The package whose bin it runs; the runner's own name when left out. */
      readonly package?: string
      /** The runner id its results carry: Provino runs the Jest tree, so it is the Jest dialect's. */
      readonly subjectRunner: RunnerId
      readonly nodeArgs: readonly string[]
      readonly args: readonly string[]
      readonly cacheKind: CacheKind
    } & (
      | { readonly config: string }
      | { readonly configs: Readonly<Partial<Record<ProvinoIsolation, string>>> }
    )
  >
> = {
  jest: {
    subjectRunner: 'jest',
    nodeArgs: [],
    config: 'jest.config.json',
    args: ['--ci'],
    cacheKind: 'jest',
  },
  vitest: {
    subjectRunner: 'vitest',
    nodeArgs: [],
    config: 'vitest.config.ts',
    args: ['run'],
    cacheKind: 'vite',
  },
  provino: {
    ...PROVINO_BIN,
    subjectRunner: 'provino:jest',
    tree: 'jest',
    configs: PROVINO_CONFIG,
    args: ['run'],
  },
  'provino-native': {
    ...PROVINO_BIN,
    subjectRunner: 'provino:native',
    tree: 'native',
    configs: NATIVE_CONFIG,
    args: ['run'],
  },
  'provino-vitest': {
    ...PROVINO_BIN,
    subjectRunner: 'provino:vitest',
    tree: 'vitest',
    config: 'vitest.config.ts',
    args: ['vitest', 'run'],
  },
}

/**
 * The built bin of a resolved package (`<package>/dist/cli.js`), run with no source condition.
 * Without a `dist`, `BENCH_RUNNER_NOT_BUILT`.
 */
function builtPackage(found: RunnerPackage): RunnerPackage {
  const built = join(found.bin.slice(0, found.bin.length - found.binInPackage.length), BUILT_BIN)
  if (!existsSync(built)) {
    throw new BenchError(
      'BENCH_RUNNER_NOT_BUILT',
      `${built} does not exist; run pnpm build first (--bin built runs the built bin)`,
    )
  }
  return { version: found.version, bin: built, binInPackage: BUILT_BIN }
}

function installedPackage(name: string): RunnerPackage {
  try {
    return resolveRunnerPackage(name, import.meta.url)
  } catch (cause) {
    throw new BenchError('BENCH_RUNNER_NOT_FOUND', `${name} is not installed for @provino/bench`, {
      cause,
    })
  }
}

/**
 * How to run one runner on a suite: the command, where, with what environment, and which caches
 * a cold run deletes.
 * @public
 */
export interface RunnerPlan {
  readonly runner: RunnerName
  readonly version: string
  readonly cwd: string
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly caches: readonly CacheDir[]
  /** The reproducible command, run from the repository root. */
  readonly command: string
  /** The runner's config file, relative to the repository root. */
  readonly configPath: string
  /** Provino's isolation tier; `runner-default` for Jest and Vitest, which run at their defaults. */
  readonly isolation: IsolationMode
  /** The Provino bin this plan runs; `source` for Jest and Vitest, which have no other. */
  readonly bin: BinKind
  /** The pool a Provino run was asked for with `--pool`; `undefined` is the config's default. */
  readonly pool: BenchPool | undefined
  /** The Provino command: `run` over a `provino.*config`, or `jest` over the tree's `jest.config.json`. */
  readonly via: 'run' | 'jest'
}

/**
 * Whether a Provino plan runs through `provino jest` (on the tree's `jest.config.json`) rather
 * than `provino run`: the realm tier of a jsdom suite. A `provino.config` names its environment
 * from Provino's own table, whose jsdom runs in the worker's realm only and is refused at `realm`;
 * a Jest project's `testEnvironment` runs through Jest's environment class in a context of its
 * own, which is what `provino jest` does at `realm` by default and what that leg measures.
 * @public
 */
export function runsAsJest(spec: SuiteSpec, runner: RunnerName, tier: ProvinoIsolation): boolean {
  return runner === 'provino' && tier === 'realm' && spec.kind === 'jsdom'
}

/**
 * Plans a runner on a suite. Jest runs `--ci` with its config in `jest/`; Vitest runs `run` with
 * its config in `vitest/` at its default isolation; Provino runs `provino run` (its bin, from
 * source) with its config in `jest/`, next to Jest's. `NODE_COMPILE_CACHE` points at
 * `<suite>/.cache/node-<runner>` so a cold run can delete it. `extraArgs` go last (the check uses
 * them for the report output). The runner's package is the one installed for this package; without
 * it, `BENCH_RUNNER_NOT_FOUND`.
 *
 * `options.pool` adds `--pool <pool>` to a Provino runner's arguments (Jest and Vitest ignore it).
 * `options.isolation` is Provino's tier: it picks the config file (`provino.config.mjs` for
 * `registry`, the default, or `provino.none.config.mjs`). Jest and Vitest ignore it and run at their
 * defaults (`runner-default`).
 *
 * `provino-native` is the same bin on the `native/` tree, with `provino.config.ts` (or
 * `provino.none.config.ts`). `options.bin` is `source` by default; `built` runs the package's
 * `dist/cli.js` without the source condition, and a package with no `dist` is
 * `BENCH_RUNNER_NOT_BUILT`. `options.resolvePackage` is a test seam for where the package is.
 *
 * Every variant of one runner (every tier and pool) shares one tree and one set of cache
 * directories. Cold rounds stay clean: a cold run deletes them right before its own run. Warm
 * rounds share state: the transform and compile caches, and the results cache, which only orders
 * the next run's files (it never skips one) but is history another variant wrote.
 * @public
 */
export function planRunner(
  spec: SuiteSpec,
  runner: RunnerName,
  options?: {
    readonly paths?: BenchPaths
    readonly extraArgs?: readonly string[]
    readonly isolation?: ProvinoIsolation
    readonly pool?: BenchPool
    readonly bin?: BinKind
    readonly resolvePackage?: (name: string) => RunnerPackage
  },
): RunnerPlan {
  const { repoRoot, suitesRoot } = options?.paths ?? DEFAULT_PATHS
  const setup = RUNNER_SETUP[runner]
  const { cacheKind, tree = runner, package: packageName = runner } = setup
  const tier = options?.isolation ?? 'registry'
  const tiered = 'configs' in setup
  const isolation: IsolationMode = tiered ? tier : 'runner-default'
  const via = runsAsJest(spec, runner, tier) ? 'jest' : 'run'
  // `provino jest --ci` reads the tree's Jest config; its pool is `--workerThreads`, not `--pool`.
  const leading = via === 'jest' ? ['jest', '--ci'] : setup.args
  const config = via === 'jest' ? 'jest.config.json' : tiered ? setup.configs[tier] : setup.config
  if (config === undefined) {
    throw new BenchError(
      'BENCH_USAGE',
      `${runner} has no ${tier} tier (realm is the Jest dialect's: --runner provino)`,
    )
  }
  const bin: BinKind =
    options?.bin === 'built' && packageName === PROVINO_BIN.package ? 'built' : 'source'
  const root = suiteDir(spec, suitesRoot)
  const found = (options?.resolvePackage ?? installedPackage)(packageName)
  const pkg = bin === 'built' ? builtPackage(found) : found
  const nodeArgs = bin === 'built' ? [] : setup.nodeArgs
  const cwd = join(root, tree)
  const pool = tiered ? options?.pool : undefined
  const args = [
    ...leading,
    '--config',
    config,
    ...(pool === undefined ? [] : via === 'jest' ? poolFlagsOfJest(pool) : ['--pool', pool]),
    ...(options?.extraArgs ?? []),
  ]
  const compileCache = join(root, '.cache', `node-${runner}`)
  const toolCache = join(
    root,
    cacheKind === 'provino'
      ? // `provino jest` keeps its caches under the Jest config's cacheDirectory, `<suite>/.cache/jest`.
        via === 'jest'
        ? join('.cache', 'jest', 'provino')
        : join(tree, 'node_modules', '.cache', 'provino')
      : join('.cache', cacheKind),
  )

  const shownBin = relative(cwd, join(PACKAGE_DIR, 'node_modules', packageName, pkg.binInPackage))
  const command = [
    `cd ${relative(repoRoot, cwd)} &&`,
    `NODE_COMPILE_CACHE=${relative(cwd, compileCache)}`,
    'node',
    ...nodeArgs,
    shownBin,
    ...args,
  ].join(' ')

  return {
    runner,
    version: pkg.version,
    cwd,
    argv: [process.execPath, ...nodeArgs, pkg.bin, ...args],
    env: { NODE_COMPILE_CACHE: compileCache },
    caches: [
      { kind: cacheKind, path: toolCache },
      { kind: 'node-compile', path: compileCache },
    ],
    command,
    configPath: relative(repoRoot, join(cwd, config)),
    isolation,
    bin,
    pool,
    via,
  }
}

function poolFlagsOfJest(pool: BenchPool): readonly string[] {
  return pool === 'threads' ? ['--workerThreads'] : []
}

/**
 * The bench subject and run spec for a planned runner. Jest and Vitest are measured at their
 * defaults (`runner-default`); Provino is `provino:jest` (the Jest dialect) at the plan's tier, with
 * `:<pool>` after its id when a pool was asked for.
 * @public
 */
export function toSubjectSpec(plan: RunnerPlan): BenchSubjectSpec {
  const subject: BenchSubject = {
    // A chosen pool is part of the id (`provino:native:threads`), so records of two pools never
    // look alike; the isolation tier is its own field.
    runner:
      plan.pool === undefined
        ? RUNNER_SETUP[plan.runner].subjectRunner
        : `${RUNNER_SETUP[plan.runner].subjectRunner}:${plan.pool}`,
    version: plan.version,
    isolation: plan.isolation,
    command: plan.command,
    configPath: plan.configPath,
  }
  return { subject, argv: plan.argv, cwd: plan.cwd, env: plan.env, caches: plan.caches }
}
