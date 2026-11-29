// B25c, T11.15: a resolved Vitest project as a `NeutralProject`: discovery, setup files, the
// environment, aliases and the policy keys its config sets. A key the reader reads and does not
// apply is a `VITEST_CONFIG_NOT_APPLIED` warning that names the phase that will (gap 9's rule), so
// nothing is dropped silently. Nothing here names a neutral package's internals: the values are
// policy keys over the dialect's own.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { moduleRef } from '@provino/policy'
import type {
  Diagnostic,
  JsonValue,
  ModuleMapperFactory,
  NeutralProject,
  PolicyOverrides,
  SerializedModuleMapper,
} from '@provino/types'
import { environmentOptionsKey } from '../internal/environment-options-key.ts'
import { VitestConfigError } from './errors.ts'
import { vitestSequenceOf } from './file-order.ts'
import { globToRegexSource } from './glob.ts'
import type { VitestResolvedProject } from './normalize.ts'
import { isRec, type Rec } from './util.ts'
import { mergeAlias, normalizeAlias } from './vite-merge.ts'
import type { VitestBridged } from './vite-plugins.ts'

const SOURCE_EXTENSIONS: readonly string[] = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs', 'tsx', 'jsx']

/** A key (dotted path into `test`) read and not applied yet, with why when there is more to say. */
const NOT_APPLIED: readonly (readonly [string, string])[] = [
  ['retry', 'no policy key carries a retry count yet'],
  ['minWorkers', ''],
  ['coverage', ''],
  ['fakeTimers', ''],
  ['env', 'it reaches import.meta.env only'],
  ['sequence.concurrent', ''],
  ['sequence.setupFiles', ''],
  ['onConsoleLog', ''],
  ['onStackTrace', ''],
  ['execArgv', ''],
  ['server', ''],
  ['deps', ''],
  ['css', ''],
]

/**
 * The `test` keys Provino applies: this reader's, the resolver's (`normalize.ts`) and the run-wide
 * ones `provino vitest` reads from the root (`reporters` to `logHeapUsage`). Any other key a
 * config sets, and not in `NOT_APPLIED`, is `VITEST_CONFIG_NOT_APPLIED`.
 * `cli.test.ts` holds every `config` row of the command line to it.
 */
export const VITEST_APPLIED_TEST_KEYS: ReadonlySet<string> = new Set([
  'name',
  'root',
  'dir',
  'include',
  'exclude',
  'projects',
  'watch',
  'browser',
  'typecheck',
  'environment',
  'environmentOptions',
  'dom',
  'alias',
  'globals',
  'isolate',
  'pool',
  'allowOnly',
  'maxConcurrency',
  'testTimeout',
  'hookTimeout',
  'teardownTimeout',
  'sequence',
  'clearMocks',
  'mockReset',
  'restoreMocks',
  'unstubEnvs',
  'unstubGlobals',
  'passWithNoTests',
  'slowTestThreshold',
  'snapshotSerializers',
  'snapshotFormat',
  'setupFiles',
  'globalSetup',
  'provide',
  'reporters',
  'outputFile',
  'bail',
  'maxWorkers',
  'fileParallelism',
  'silent',
  'includeTaskLocation',
  'logHeapUsage',
])

/** The `test.sequence` keys this reader applies (`shuffle`, `seed`, `hooks`). */
const APPLIED_SEQUENCE_KEYS: ReadonlySet<string> = new Set(['shuffle', 'seed', 'hooks'])

function read(record: Rec, path: string): unknown {
  let current: unknown = record
  for (const part of path.split('.')) {
    if (!isRec(current)) return undefined
    current = current[part]
  }
  return current
}

function jsonOf(value: unknown, key: string, diagnostics: Diagnostic[]): JsonValue | undefined {
  try {
    const text = JSON.stringify(value)
    return text === undefined ? undefined : (JSON.parse(text) as JsonValue)
  } catch {
    diagnostics.push({
      level: 'warning',
      code: 'VITEST_CONFIG_NOT_SERIALIZABLE',
      message: `${key} can't cross to a worker as data and was dropped`,
      key,
    })
    return undefined
  }
}

/**
 * `define`'s plain keys as Vitest 5.0.5 applies them: each JSON value is a global of the worker,
 * set before the setup files (`test.defines`; the bridge reads it from `resolveConfig`).
 */
function definedGlobals(
  bridged: VitestBridged | undefined,
  diagnostics: Diagnostic[],
): { readonly globalValues: Readonly<Record<string, JsonValue>> } | undefined {
  const defines = bridged?.result.defines
  if (defines === undefined || Object.keys(defines).length === 0) return undefined
  const values = jsonOf(defines, 'define', diagnostics)
  return isRec(values) ? { globalValues: values as Record<string, JsonValue> } : undefined
}

function list(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

/** A `setupFiles`/`globalSetup`/`snapshotSerializers` entry as an absolute path. */
function absolute(entry: string, root: string, key: string): string {
  if (entry.startsWith('file:')) return new URL(entry).pathname
  if (entry.startsWith('.') || entry.startsWith('/')) return resolve(root, entry)
  try {
    return createRequire(join(root, 'noop.js')).resolve(entry)
  } catch (cause) {
    // Vitest reads a name that is no package as a path from the root (`vitest.setup.ts`).
    const fromRoot = resolve(root, entry)
    if (existsSync(fromRoot)) return fromRoot
    throw new VitestConfigError(
      'VITEST_CONFIG_INVALID',
      `${key}: can't resolve "${entry}" from ${root}`,
      { cause },
    )
  }
}

/**
 * Vite's `resolve.alias` merged with `test.alias` as the one mapper that applies plugin-alias's
 * rule exactly (`@provino/resolver`'s `viteAliasMapper`), or none when there are no entries.
 */
function viteAliasMappers(alias: unknown): SerializedModuleMapper[] {
  const aliases = normalizeAlias(alias).flatMap(({ find, replacement }) =>
    typeof replacement !== 'string' || !(typeof find === 'string' || find instanceof RegExp)
      ? []
      : [
          {
            find: typeof find === 'string' ? find : { source: find.source, flags: find.flags },
            replacement,
          },
        ],
  )
  if (aliases.length === 0) return []
  return [
    {
      factory: moduleRef<ModuleMapperFactory>(
        import.meta.resolve('@provino/resolver/vite-alias'),
        'viteAliasMapper',
      ),
      options: { aliases },
    },
  ]
}

/** A key read and not applied: a warning that names the phase that will. */
function notApplied(diagnostics: Diagnostic[], key: string, message: string): void {
  diagnostics.push({ level: 'warning', code: 'VITEST_CONFIG_NOT_APPLIED', message, key })
}

/** Each `sequence.hooks` value: the order of the `before` hooks, then of the `after` hooks (D60). */
const HOOK_ORDERS = {
  stack: ['declaration', 'reverse'],
  list: ['declaration', 'declaration'],
  parallel: ['parallel', 'parallel'],
} as const

/** Vitest's `sequence.hooks` as the policy's per-kind order (D60). */
function hookOrder(hooks: unknown): PolicyOverrides['core'] | undefined {
  if (typeof hooks !== 'string' || !Object.hasOwn(HOOK_ORDERS, hooks)) return undefined
  const [before, after] = HOOK_ORDERS[hooks as keyof typeof HOOK_ORDERS]
  return { hookOrder: { beforeAll: before, beforeEach: before, afterEach: after, afterAll: after } }
}

/**
 * What a Vitest root project gives the run under `test.projects` (Vitest's `coreWorkspaceProject`,
 * which runs no file): its `globalSetup`, run once for it whether or not a child extends it
 * (`core.ts` `initializeGlobalSetup` adds the root project), and its `provide`; every project
 * gets both under its own (`project.ts` `getProvidedContext`). The paths are absolute.
 * @public
 */
export interface VitestRootLayer {
  readonly setup: readonly string[]
  readonly teardown: readonly string[]
  readonly provide?: Readonly<Record<string, unknown>>
  /** The root project's `name` (`''` when the config gives none) and root, as its setup sees them. */
  readonly project: { readonly name: string; readonly root: string }
}

/**
 * The root project's layer when `test.projects` splits the config (`undefined` when the root is
 * the run's one project, whose setup and values are its own). Recorded:
 * `cli/vitest-provide-inject-projects`.
 * @public
 */
export function vitestRootLayer(resolved: {
  readonly root: VitestResolvedProject
  readonly projects: readonly VitestResolvedProject[]
}): VitestRootLayer | undefined {
  const { root } = resolved
  if (resolved.projects.includes(root)) return undefined
  const { test } = root
  return {
    setup: list(test.globalSetup).map((entry) => absolute(entry, root.root, 'test.globalSetup')),
    teardown: [],
    ...(isRec(test.provide) && Object.keys(test.provide).length > 0
      ? { provide: { ...test.provide } }
      : {}),
    project: { name: root.name, root: root.root },
  }
}

/**
 * Turns a resolved project into a neutral one, with the warnings for what it reads and doesn't
 * apply.
 * @public
 */
export function vitestProjectToNeutral(
  project: VitestResolvedProject,
  bridged?: VitestBridged,
): {
  readonly project: NeutralProject
  readonly diagnostics: readonly Diagnostic[]
} {
  const diagnostics: Diagnostic[] = []
  const { root, test, given } = project
  for (const [key, why] of NOT_APPLIED) {
    if (read(given as Rec, key) === undefined) continue
    notApplied(
      diagnostics,
      `test.${key}`,
      `test.${key} is read and not applied yet${why === '' ? '' : `: ${why}`}`,
    )
  }
  if (given.allowOnly === false) {
    notApplied(
      diagnostics,
      'test.allowOnly',
      'test.allowOnly false is read and not applied outside CI',
    )
  }
  const warned = new Set(NOT_APPLIED.map(([key]) => key))
  for (const key of Object.keys(given)) {
    if (VITEST_APPLIED_TEST_KEYS.has(key) || warned.has(key)) continue
    notApplied(diagnostics, `test.${key}`, `test.${key} is read and not applied`)
  }
  if (isRec(given.sequence)) {
    for (const key of Object.keys(given.sequence)) {
      if (APPLIED_SEQUENCE_KEYS.has(key) || warned.has(`sequence.${key}`)) continue
      notApplied(
        diagnostics,
        `test.sequence.${key}`,
        `test.sequence.${key} is read and not applied`,
      )
    }
  }
  // What the bridge applied (B25g): the plugins run in the worker, and a `define` whose every key
  // Vitest makes a global (a plain name with a JSON value) is `globalValues`.
  const applied: readonly string[] = bridged === undefined ? [] : ['plugins', 'define']
  const scriptDefines = bridged === undefined ? [] : Object.keys(bridged.result.scriptDefines)
  if (scriptDefines.length > 0) {
    notApplied(
      diagnostics,
      'define',
      `define keys Vitest evaluates in the worker are read and not applied yet: ${scriptDefines.join(', ')}`,
    )
  }
  // What the bridge read and no neutral key carries: the JSX settings (the pipeline takes its own
  // from the tsconfig) and the conditions the config or a plugin added.
  if (bridged?.result.jsx != null) {
    notApplied(
      diagnostics,
      'oxc.jsx',
      'the JSX settings the Vite config resolves to are read and not applied yet',
    )
  }
  if (
    bridged !== undefined &&
    bridged.result.resolveConditions.length > 0 &&
    read(project.vite as Rec, 'resolve.conditions') === undefined
  ) {
    notApplied(
      diagnostics,
      'resolve.conditions',
      `resolve.conditions a plugin adds are read and not applied yet: ${bridged.result.resolveConditions.join(', ')}`,
    )
  }
  for (const key of ['define', 'resolve.conditions', 'plugins']) {
    if (read(project.vite as Rec, key) === undefined || applied.includes(key)) continue
    if (key === 'plugins' && !project.needsVite) continue
    notApplied(
      diagnostics,
      key,
      key === 'plugins'
        ? 'plugins are read by the Vite bridge (`@provino/dialect-vitest/vite-bridge`) and hosted by `@provino/transform/vite`; running them in a worker is not supported yet'
        : `${key} is read and not applied yet: the Vite bridge reads it, and a worker does not apply it yet`,
    )
  }
  const sequence = isRec(test.sequence) ? test.sequence : {}
  // `shuffle: true` shuffles the files too; the file order is the command's (`vitestFileOrder`,
  // read from the root's `test.sequence`), not a project's.
  const shuffleTests = vitestSequenceOf(sequence).tests
  const environmentName = typeof test.environment === 'string' ? test.environment : 'node'
  const environmentOptions = isRec(test.environmentOptions) ? test.environmentOptions : {}
  const options = environmentOptions[environmentOptionsKey(environmentName)]
  const environmentJson = isRec(options)
    ? (jsonOf(options, 'test.environmentOptions', diagnostics) ?? {})
    : {}
  const viteAlias = isRec(project.vite.resolve) ? project.vite.resolve.alias : undefined
  // Vitest merges `test.alias` into `resolve.alias` with Vite's `mergeAlias` (recorded: a `test.alias`
  // entry wins over a `resolve.alias` entry with the same find, `resolve/vite-alias-order`).
  const mappers = viteAliasMappers(mergeAlias(viteAlias, test.alias))
  const include = list(test.include)
  const exclude = list(test.exclude)
  const dir = typeof test.dir === 'string' ? resolve(root, test.dir) : root
  const serializers = list(test.snapshotSerializers).map((entry) =>
    absolute(entry, root, 'test.snapshotSerializers'),
  )
  const format = isRec(test.snapshotFormat) ? test.snapshotFormat : undefined
  const { escapeString, printBasicPrototype, ...otherFormat } = format ?? {}
  const pool = test.pool === 'threads' ? 'threads' : 'forks'
  const isolate = test.isolate !== false
  const seed = typeof sequence.seed === 'number' ? sequence.seed : undefined
  const core: NonNullable<PolicyOverrides['core']> = {
    injectGlobals: test.globals === true,
    ...(typeof test.maxConcurrency === 'number' ? { maxConcurrency: test.maxConcurrency } : {}),
    timeouts: {
      ...(typeof test.testTimeout === 'number' ? { test: test.testTimeout } : {}),
      ...(typeof test.hookTimeout === 'number' ? { hook: test.hookTimeout } : {}),
      ...(typeof test.teardownTimeout === 'number' ? { teardown: test.teardownTimeout } : {}),
    },
    ...(hookOrder(sequence.hooks) ?? {}),
    // Vitest's `allowOnly` defaults to `!isCI` (the policy's `not-in-ci`); `true` allows `.only` on CI.
    ...(test.allowOnly === true ? { allowOnly: 'always' as const } : {}),
  }
  const policy: PolicyOverrides = {
    core,
    mock: {
      between: {
        clear: test.clearMocks === true,
        reset: test.mockReset === true,
        restore: test.restoreMocks === true,
        unstubEnvs: test.unstubEnvs === true,
        unstubGlobals: test.unstubGlobals === true,
      },
    },
    orchestrator: {
      include,
      exclude,
      pool: { default: pool },
      ...(isolate
        ? {}
        : {
            isolationDefault: {
              default: 'none',
              byEnvironment: { jsdom: 'none', 'happy-dom': 'none' },
            },
          }),
      passWithNoTests: test.passWithNoTests === true,
      ...(typeof test.slowTestThreshold === 'number'
        ? { slowTestThresholdMs: test.slowTestThreshold }
        : {}),
    },
    snapshot: {
      serializers,
      ...(format === undefined
        ? {}
        : {
            format: {
              ...(typeof escapeString === 'boolean' ? { escapeString } : {}),
              ...(typeof printBasicPrototype === 'boolean' ? { printBasicPrototype } : {}),
              extra: (jsonOf(otherFormat, 'test.snapshotFormat', diagnostics) ?? {}) as Record<
                string,
                JsonValue
              >,
            },
          }),
    },
  }
  const neutral: NeutralProject = {
    name: project.name,
    rootDir: root,
    discovery: {
      roots: [dir],
      extensions: [...SOURCE_EXTENSIONS],
      includePatterns: { kind: 'glob', patterns: include },
      excludePatterns: exclude.map((glob) => globToRegexSource(glob, root)),
      crawlIgnorePatterns: [],
    },
    setupFiles: [],
    setupFilesAfterEnv: list(test.setupFiles).map((entry) =>
      absolute(entry, root, 'test.setupFiles'),
    ),
    globalSetup: list(test.globalSetup).map((entry) => absolute(entry, root, 'test.globalSetup')),
    globalTeardown: [],
    ...(isRec(test.provide) && Object.keys(test.provide).length > 0
      ? { provide: { ...test.provide } }
      : {}),
    environment: {
      name: environmentName,
      options: environmentJson as Record<string, JsonValue>,
      // A docblock environment with no `-options` gets the whole object (Vitest 5.0.5's
      // `runtime/workers/base.ts`: `environmentOptions || config.environmentOptions || {}`).
      resolverOptions: (jsonOf(environmentOptions, 'test.environmentOptions', diagnostics) ??
        {}) as Record<string, JsonValue>,
    },
    aliases: [],
    ...(mappers.length === 0 ? {} : { mappers }),
    transforms: [],
    transformIgnorePatterns: [],
    snapshotSerializers: serializers,
    importMetaEnv: project.importMetaEnv,
    ...(bridged?.moduleHost === undefined ? {} : { moduleHost: bridged.moduleHost }),
    ...(definedGlobals(bridged, diagnostics) ?? {}),
    ...(seed === undefined ? {} : { seed }),
    ...(shuffleTests ? { randomize: true as const } : {}),
    policy,
  }
  return { project: neutral, diagnostics }
}
