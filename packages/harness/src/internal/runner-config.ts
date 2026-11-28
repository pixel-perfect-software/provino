// The config the recorder writes for each runner. Fixtures carry none, so this is the one place
// that decides how Jest and Vitest are run for a golden.
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  type FixtureProfile,
  GOLDENS_DIR,
  type JestFixtureConfig,
  type MockCleanup,
} from '../fixture.ts'

const LOCALE = 'C.UTF-8'
const INHERITED_NOISE: ReadonlySet<string> = new Set([
  'NODE_TEST_CONTEXT',
  'FORCE_COLOR',
  'NODE_ENV',
  'JEST_WORKER_ID',
  'VITEST',
  // Istanbul's text report is as wide as Jest's `getMaxCols` says, which reads `COLUMNS` when
  // stdout is not a terminal: a terminal's width would change a coverage golden.
  'COLUMNS',
  // std-env (Vitest's) reads these as "an agent runs this" or "GitHub Actions runs this", and
  // Vitest's defaults follow (`reporters`, `watch`): a golden would differ between a terminal, an
  // agent's shell and CI. The list is std-env 4's `detectAgent` and the GitHub provider.
  'AI_AGENT',
  'AUGMENT_AGENT',
  'CLAUDECODE',
  'CLAUDE_CODE',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'COPILOT_AGENT',
  'COPILOT_CLI',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'GITHUB_ACTIONS',
  'GOOSE_PROVIDER',
  'JUNIE_DATA',
  'JUNIE_SHIM_PATH',
  'OPENCODE',
  'REPL_ID',
])

/**
 * The environment variable that names the file `trace(step)` appends to. The recorder sets it, so
 * a fixture's own `env` cannot move the trace.
 */
export const TRACE_ENV = 'PROVINO_TRACE_FILE'

/**
 * The source of the setup file both runners load before each test file. It installs
 * `globalThis.trace(step)`, which appends the step and a newline to the file in `TRACE_ENV`.
 * The append is synchronous, so steps land in call order even for concurrent tests. It needs no
 * import (Jest runs it as CommonJS, Vitest as ESM) and its types are erasable.
 */
export function traceSetupSource(): string {
  return [
    "const fs = process.getBuiltinModule('node:fs')",
    `const file = process.env.${TRACE_ENV}`,
    `if (file === undefined) throw new Error('${TRACE_ENV} is not set')`,
    'const target = globalThis as { trace?: (step: string) => void }',
    "target.trace = (step: string) => fs.appendFileSync(file, String(step) + '\\n')",
    '',
  ].join('\n')
}

/**
 * The path of the observe setup (`observe-setup.ts`), a source file with no import that Jest,
 * Vitest and the corpus checks all load as it is. The recorder copies it beside the trace setup.
 */
export const OBSERVE_SETUP_PATH: string = path.join(import.meta.dirname, 'observe-setup.ts')

/** What a runner config takes besides the trace setup. */
export interface RunnerConfigOptions {
  /** The copied observe setup, loaded after the trace setup (it traces through `trace`). */
  readonly observeSetupFile?: string
  /** The fixture's `mockCleanup`: only the keys it sets reach the runner's config. */
  readonly mockCleanup?: MockCleanup
  /** The fixture's `jestEsm`: Jest's transformer also turns `import` into `require`. */
  readonly jestEsm?: true
  /** The fixture's `jestTypeScript`: Jest's documented TypeScript setup in place of the recorder's. */
  readonly jestTypeScript?: 'babel'
  /** The fixture's `jestTransformJs`: Jest's transformer also takes `.js`, `.cjs` and `.mjs` files. */
  readonly jestTransformJs?: true
  /** The fixture's `jestConfig`: Jest's `roots` and `unmockedModulePathPatterns`. */
  readonly jestConfig?: JestFixtureConfig
  /** The fixture's `config` overlay for this runner, applied last (`applyOverlay`). */
  readonly overlay?: Readonly<Record<string, unknown>>
  /**
   * Vitest only: the recorder's JSON results file. When the overlay sets `test.reporters`, the
   * recorder's `['json', { outputFile }]` is added to that list (`vitestReportersInConfig`), since a
   * command-line `--reporter` would replace it, and a command-line `--outputFile` would send every
   * reporter's document to the one file.
   */
  readonly jsonOutputFile?: string
}

/**
 * Whether a Vitest overlay names its own reporters, so the recorder's json reporter goes into the
 * config beside them, not on the command line (B25g: a junit reporter's options, a custom module).
 */
export function vitestReportersInConfig(
  overlay: Readonly<Record<string, unknown>> | undefined,
): boolean {
  const test = overlay?.test
  return isPlainRecord(test) && Array.isArray(test.reporters)
}

/** The overlay arrays that add to the recorder's instead of replacing them, by dotted path. */
const APPENDED: ReadonlySet<string> = new Set([
  'setupFiles',
  'setupFilesAfterEnv',
  'test.setupFiles',
])

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Lays a fixture's `config` overlay over a runner config: objects merge key by key, an array
 * replaces, except the setup-file lists (`APPENDED`), whose entries go after the recorder's, so
 * the trace and observe setups still run first. The manifest parser has already refused the keys
 * the recorder owns.
 */
export function applyOverlay(
  base: Readonly<Record<string, unknown>>,
  overlay: Readonly<Record<string, unknown>> | undefined,
  prefix = '',
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(overlay ?? {})) {
    const dotted = prefix === '' ? key : `${prefix}.${key}`
    const current = out[key]
    if (APPENDED.has(dotted) && Array.isArray(current) && Array.isArray(value)) {
      out[key] = [...current, ...value]
    } else if (isPlainRecord(current) && isPlainRecord(value)) {
      out[key] = applyOverlay(current, value, dotted)
    } else {
      out[key] = value
    }
  }
  return out
}

/**
 * Jest's options for a fixture's `jestConfig`: `roots` become `<rootDir>/<dir>` entries, the
 * patterns are passed as they are.
 */
export function jestFixtureOptions(config: JestFixtureConfig | undefined): {
  roots?: string[]
  unmockedModulePathPatterns?: string[]
} {
  return {
    ...(config?.roots === undefined
      ? {}
      : { roots: config.roots.map((dir) => `<rootDir>/${dir}`) }),
    ...(config?.unmockedModulePathPatterns === undefined
      ? {}
      : { unmockedModulePathPatterns: [...config.unmockedModulePathPatterns] }),
  }
}

/**
 * Jest's options for a fixture's `mockCleanup`: `clear` is `clearMocks`, `reset` is `resetMocks`
 * and `restore` is `restoreMocks`. Jest has no unstub options, and the manifest refuses them.
 */
export function jestMockCleanupOptions(cleanup: MockCleanup | undefined): {
  clearMocks?: boolean
  resetMocks?: boolean
  restoreMocks?: boolean
} {
  return {
    ...(cleanup?.clear === undefined ? {} : { clearMocks: cleanup.clear }),
    ...(cleanup?.reset === undefined ? {} : { resetMocks: cleanup.reset }),
    ...(cleanup?.restore === undefined ? {} : { restoreMocks: cleanup.restore }),
  }
}

/**
 * Vitest's options for a fixture's `mockCleanup`: `clear` is `clearMocks`, `reset` is `mockReset`,
 * `restore` is `restoreMocks`, and the two unstubs keep their names.
 */
export function vitestMockCleanupOptions(cleanup: MockCleanup | undefined): {
  clearMocks?: boolean
  mockReset?: boolean
  restoreMocks?: boolean
  unstubEnvs?: boolean
  unstubGlobals?: boolean
} {
  return {
    ...(cleanup?.clear === undefined ? {} : { clearMocks: cleanup.clear }),
    ...(cleanup?.reset === undefined ? {} : { mockReset: cleanup.reset }),
    ...(cleanup?.restore === undefined ? {} : { restoreMocks: cleanup.restore }),
    ...(cleanup?.unstubEnvs === undefined ? {} : { unstubEnvs: cleanup.unstubEnvs }),
    ...(cleanup?.unstubGlobals === undefined ? {} : { unstubGlobals: cleanup.unstubGlobals }),
  }
}

/** Anything a runner config can hold; JSON-safe by construction. */
export interface JestConfigFile {
  readonly rootDir: string
  readonly transform: Readonly<
    Record<
      string,
      string | readonly [string, { readonly jestEsm: true }] | readonly [string, BabelJestOptions]
    >
  >
  readonly setupFiles: readonly string[]
  readonly testMatch: readonly string[]
  readonly testPathIgnorePatterns: readonly string[]
  readonly testLocationInResults: true
  readonly cacheDirectory: string
  readonly watchman: false
  readonly clearMocks?: boolean
  readonly resetMocks?: boolean
  readonly restoreMocks?: boolean
  readonly roots?: readonly string[]
  readonly unmockedModulePathPatterns?: readonly string[]
  /** What a fixture's `config` overlay adds (`applyOverlay`). */
  readonly [option: string]: unknown
}

/** The options a fixture's `jestTypeScript: "babel"` gives `babel-jest`: Babel's own. */
export interface BabelJestOptions {
  readonly presets: readonly string[]
  readonly plugins: readonly string[]
}

// Resolved from this file, so they are found from a work directory under `.record/` too.
const BABEL_JEST = createRequire(import.meta.url).resolve('babel-jest')
const PRESET_TYPESCRIPT = createRequire(import.meta.url).resolve('@babel/preset-typescript')
const MODULES_COMMONJS = createRequire(import.meta.url).resolve(
  '@babel/plugin-transform-modules-commonjs',
)

/**
 * Jest's documented TypeScript setup (D123): `babel-jest` with `@babel/preset-typescript`, as a
 * project's `babel.config.js` gives it. The documentation's `@babel/preset-env` with `targets: {
 * node: 'current' }` is, on the Node versions recorded, the CommonJS transform of `import` and
 * `export` only, so `jestEsm` adds that plugin and nothing else.
 */
function babelTypeScript(options: RunnerConfigOptions): readonly [string, BabelJestOptions] {
  return [
    BABEL_JEST,
    {
      presets: [PRESET_TYPESCRIPT],
      plugins: options.jestEsm === true ? [MODULES_COMMONJS] : [],
    },
  ]
}

/**
 * Jest runs `*.test.ts` except `*.vitest.test.ts`. Types are stripped by the harness transformer,
 * which hands the result to `babel-jest`, unless the fixture asks for Jest's documented setup
 * (`jestTypeScript`). `setupFile` is the trace setup (`traceSetupSource`).
 */
export function jestConfig(
  workDir: string,
  transformerPath: string,
  setupFile: string,
  options: RunnerConfigOptions = {},
): JestConfigFile {
  const base: JestConfigFile = {
    rootDir: workDir,
    transform: {
      [options.jestTransformJs === true ? '\\.[cm]?[jt]s$' : '\\.[cm]?ts$']:
        options.jestTypeScript === 'babel'
          ? babelTypeScript(options)
          : options.jestEsm === true
            ? [transformerPath, { jestEsm: true }]
            : transformerPath,
    },
    setupFiles: setupFilesOf(setupFile, options),
    testMatch: ['<rootDir>/**/*.test.ts'],
    testPathIgnorePatterns: ['/node_modules/', `/${GOLDENS_DIR}/`, '\\.vitest\\.test\\.ts$'],
    testLocationInResults: true,
    cacheDirectory: path.join(workDir, '.jest-cache'),
    watchman: false,
    ...jestMockCleanupOptions(options.mockCleanup),
    ...jestFixtureOptions(options.jestConfig),
  }
  if (options.overlay === undefined) return base
  return { ...base, ...applyOverlay(base, options.overlay) } as JestConfigFile
}

function setupFilesOf(setupFile: string, options: RunnerConfigOptions): string[] {
  return options.observeSetupFile === undefined
    ? [setupFile]
    : [setupFile, options.observeSetupFile]
}

/**
 * The source of the Vitest config file: a plain object, so it needs no import. Vitest runs
 * `*.test.ts` except `*.jest.test.ts`, with globals on and task locations in the report.
 * `setupFile` is the trace setup (`traceSetupSource`); `options` adds the observe setup and the
 * fixture's `mockCleanup`. The `vitest-list` profile adds
 * `sequence.hooks: 'list'`; every other profile keeps Vitest's default (`stack`).
 */
export function vitestConfigSource(
  workDir: string,
  setupFile: string,
  profile: FixtureProfile = 'vitest',
  options: RunnerConfigOptions = {},
): string {
  const config = {
    root: workDir,
    cacheDir: path.join(workDir, '.vite'),
    test: {
      globals: true,
      includeTaskLocation: true,
      include: ['**/*.test.ts'],
      exclude: ['**/node_modules/**', `**/${GOLDENS_DIR}/**`, '**/*.jest.test.ts'],
      setupFiles: setupFilesOf(setupFile, options),
      ...vitestMockCleanupOptions(options.mockCleanup),
      ...(profile === 'vitest-list' ? { sequence: { hooks: 'list' } } : {}),
    },
  }
  const written = options.overlay === undefined ? config : applyOverlay(config, options.overlay)
  const test = written.test
  if (
    options.jsonOutputFile !== undefined &&
    vitestReportersInConfig(options.overlay) &&
    isPlainRecord(test) &&
    Array.isArray(test.reporters)
  ) {
    const reporters: unknown[] = [
      ...test.reporters,
      ['json', { outputFile: options.jsonOutputFile }],
    ]
    return `export default ${JSON.stringify({ ...written, test: { ...test, reporters } }, null, 2)}\n`
  }
  return `export default ${JSON.stringify(written, null, 2)}\n`
}

/**
 * The runner's environment: quiet, UTC, CI-style and in one locale, so output doesn't depend on
 * the caller. `LANG` and `LC_ALL` are `C.UTF-8`, and `LANGUAGE` and every other `LC_*` variable
 * are dropped, because a locale changes number, date and sort output. `extra` (a fixture's `env`)
 * is applied last.
 */
export function runnerEnv(
  base: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(base)) {
    // Inherited from `node --test`, a parent runner or a shell, any of these changes the output.
    if (name.startsWith('LC_') || name === 'LANGUAGE' || INHERITED_NOISE.has(name)) continue
    env[name] = value
  }
  return { ...env, CI: '1', NO_COLOR: '1', TZ: 'UTC', LANG: LOCALE, LC_ALL: LOCALE, ...extra }
}
