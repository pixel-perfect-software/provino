import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { parseJestArgv } from '@provino/dialect-jest/internal/node'
import type { MockCleanupStep } from '@provino/types'
import { HarnessError, type HarnessErrorCode } from './errors.ts'
import { compareStrings, isNotFound, isRecord } from './internal/guards.ts'
import { isNodeModules, walkFiles } from './internal/walk.ts'

/**
 * A runner the recorder can run.
 * @public
 */
export type FixtureRunner = 'jest' | 'vitest'

/**
 * The runners the recorder can run, in the order goldens are listed.
 * @public
 */
export const FIXTURE_RUNNERS: readonly FixtureRunner[] = ['jest', 'vitest']

/**
 * What a fixture is recorded as: a runner, or one of its recording profiles. `vitest-list` is
 * Vitest with `sequence.hooks: 'list'`; its golden is `__goldens__/vitest-list.json`.
 * @public
 */
export type FixtureProfile = FixtureRunner | 'vitest-list'

/**
 * Every profile a fixture can be recorded under, in the order goldens are listed.
 * @public
 */
export const FIXTURE_PROFILES: readonly FixtureProfile[] = [...FIXTURE_RUNNERS, 'vitest-list']

/** The profiles as `fixture.json` spells them, for error messages: `"jest" | "vitest" | ...`. */
const PROFILE_CHOICES = FIXTURE_PROFILES.map((profile) => `"${profile}"`).join(' | ')

/**
 * The real runner behind a profile, which picks the package, the test files and the converter.
 * @public
 */
export function runnerOfProfile(profile: FixtureProfile): FixtureRunner {
  return profile === 'jest' ? 'jest' : 'vitest'
}

/**
 * A fixture's `fixture.json`.
 * @public
 */
/** How Jest transforms a fixture's TypeScript when it is not the recorder's own transformer. */
export type JestTypeScript = 'babel' | 'ts-jest'

export interface FixtureManifest {
  /** What behaviour the fixture pins down. */
  readonly description: string
  /** The runners and profiles it is recorded under. */
  readonly runners: readonly FixtureProfile[]
  /**
   * Environment variables for the runner process, on top of the recorder's own. A `null` removes
   * a variable the process inherits or the recorder sets (`NO_COLOR`, for an editor that passes
   * `--colors`).
   */
  readonly env?: Readonly<Record<string, string | null>>
  /**
   * Flags for `node` itself, before the runner's bin (`--harmony-temporal`, which `NODE_OPTIONS`
   * refuses). B17a's `policy/timers-temporal` needs a Node with a `Temporal`.
   */
  readonly nodeFlags?: readonly string[]
  /**
   * The Node majors a profile's golden is checked on, for a runner that titles or prints values
   * through Node's own `util.format` and `util.inspect` (Jest's `.each` titles), whose text changes
   * between majors: `{ "jest": [24] }` checks Jest's golden on Node 24 only, where it was recorded.
   * A profile left out is checked on every Node. Provino calls the same `util.format` as Jest, so
   * on another major both print what that Node prints.
   */
  readonly nodeMajors?: Readonly<Partial<Record<FixtureProfile, readonly number[]>>>
  /**
   * The profiles (a subset of `runners`) whose test files must crash at collection, e.g. Jest on
   * `test(name)` with no function, each with the text the crash's `fileError` message must
   * contain: `{ "jest": "Missing second argument" }`. The crash's `fileError` is recorded;
   * recording fails without the crash, with a crash for another reason, and with one for a
   * profile not listed here.
   */
  readonly expectCrash?: Readonly<Partial<Record<FixtureProfile, string>>>
  /**
   * The per-test mock cleanup the runner runs under, by the neutral names of `MockPolicy.between`.
   * Only the keys given are set, so the runner's own default stands for the rest (Vitest 5's
   * `clearMocks` is on by default, Jest's is off). `recorder/runner-config.ts` maps them to Jest's
   * and Vitest's options. `unstubEnvs` and `unstubGlobals` are Vitest-only, so they are an error
   * in a fixture that lists `jest`.
   */
  readonly mockCleanup?: MockCleanup
  /**
   * Packages to install into the work directory's `node_modules/` before the run:
   * `{ "<name>": { "<relative file>": "<source>" } }`. A name may be scoped (`@scope/name`). Jest
   * does not transform `node_modules`, so the sources must be plain CommonJS; they live in the
   * manifest because `node_modules/` is gitignored and no `.js` is committed (D13).
   */
  readonly packages?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /**
   * `true`: for this fixture only, Jest's transformer also turns `import`/`export` into CommonJS
   * (`@babel/plugin-transform-modules-commonjs`), so a `*.jest.test.ts` can use `import`. Absent
   * means off, and Jest's output is unchanged.
   */
  readonly jestEsm?: true
  /**
   * `true`: the fixture brings project directories of its own and its Vitest `config` sets
   * `test.projects` (B25c: the config reader's project cases). Without it `test.projects` is a key
   * the recorder refuses, since a run with projects lists one file once per project that ran it.
   * Absent means off.
   */
  readonly vitestProjects?: true
  /**
   * `"babel"`: Jest runs the fixture's TypeScript as Jest's documentation sets it up (D123):
   * `babel-jest` with `@babel/preset-typescript` (and, with `jestEsm`, the CommonJS plugin), with
   * no type stripping before it. Absent means the recorder's own transformer (Node's type
   * stripping, then `babel-jest`), and Jest's output is unchanged. `"ts-jest"`: Jest runs every
   * script file through ts-jest with the fixture's own `tsconfig.json` (listed in `files.jest`),
   * so the golden holds what ts-jest does with TypeScript; it excludes `jestEsm` and
   * `jestTransformJs`.
   */
  readonly jestTypeScript?: JestTypeScript
  /**
   * `true`: for this fixture only, the recorder's Jest transformer also takes `.js`, `.cjs` and
   * `.mjs` files (`\.[cm]?[jt]s$`, where it takes `\.[cm]?ts$`), as Jest's default `babel-jest`
   * entry (`\.[jt]sx?$`) takes them: a file under `node_modules` that the fixture's
   * `transformIgnorePatterns` leave in goes through it (with `jestEsm`, its `import`s become
   * `require`s). Absent means off, and Jest's output is unchanged.
   */
  readonly jestTransformJs?: true
  /**
   * `true`: for this fixture only, the recorder also runs a Vitest reporter that writes each failed
   * test's errors' `diff` (the text Vitest's runner shows under the message, `processError`),
   * and the Vitest golden's errors carry it (B25b, T7.6). Vitest only (its JSON has no diff); absent
   * means off, and the golden is unchanged.
   */
  readonly captureDiff?: true
  /**
   * Jest options a module-mock case needs, for a fixture that lists `jest`: `roots` (directories
   * relative to the fixture, where Jest looks for `__mocks__` and tests; the tests then have to
   * live under one) and `unmockedModulePathPatterns` (regular expression sources that automock
   * leaves real). Vitest has neither, so the Vitest run ignores them.
   */
  readonly jestConfig?: JestFixtureConfig
  /**
   * A JSON overlay on the config the recorder writes, per runner (B14a, T1.7): Jest's options, or
   * Vitest's whole config object (`{ "test": { ... } }`). Objects merge key by key; an array
   * replaces, except Jest's `setupFiles` and `setupFilesAfterEnv` and Vitest's `test.setupFiles`,
   * which are appended after the recorder's own trace and observe setups. The keys the recorder
   * owns (where the run happens and which files it runs) and the keys `mockCleanup` or
   * `jestConfig` already set are refused.
   */
  readonly config?: FixtureConfigOverlay
  /**
   * Files written into the work directory before the run, per runner: `{ "jest": { "<relative
   * path>": "<text>" } }`. A tree as data, for a file only one runner reads (a `.snap` with that
   * runner's header) or one the repository can't hold (D13).
   */
  readonly files?: Readonly<Partial<Record<FixtureRunner, Readonly<Record<string, string>>>>>
  /**
   * A black-box run (B14a): the recorder also keeps what the run shows from outside, in the
   * golden's `observed`, and the completeness rule (every test file ran, none crashed) doesn't
   * apply.
   */
  readonly run?: FixtureRun
  /**
   * A git repository for the run (B23c): `git init` in the work directory after the files are
   * written, then `steps` in order, all under a hermetic git environment (`internal/scm.ts`). For
   * the changed-file flags, which read git. The repository's `.git` is never captured.
   */
  readonly scm?: FixtureScm
  /**
   * Runs of the runner before the captured one, each with its own extra arguments, output
   * discarded (B23c): `--onlyFailures` reads the failures an earlier run left in Jest's cache. A
   * Jest-only field. The arguments go through the same checks as `run.argv`.
   */
  readonly before?: readonly FixtureBeforeRun[]
  /**
   * A watch session (B23c Phase 3): Jest started with `--watch` or `--watchAll` on a terminal (or,
   * with `tty: false`, on a pipe), driven by `steps`, and recorded as its runs, its transcript, its
   * exit code and the files it left. Jest-only, and never beside `run` or `before`.
   */
  readonly watch?: FixtureWatch
}

/**
 * The keys a watch step's `key` names, and the bytes a terminal sends for them. Any other `key` is
 * one printable character, sent as it is.
 * @public
 */
export const WATCH_KEYS: Readonly<Record<string, string>> = {
  '<enter>': '\r',
  '<esc>': '\u001b',
  '<backspace>': '\u007f',
  '<up>': '\u001b[A',
  '<down>': '\u001b[B',
  '<ctrl-c>': '\u0003',
  '<ctrl-d>': '\u0004',
}

/**
 * One step of a watch session, run in order. Exactly one key:
 * - `waitRun`: the run log holds `n` runs (and, on a terminal, Jest has printed its usage after the
 *   last one, so it reads keys again);
 * - `waitText`: the terminal shows this text after everything an earlier step waited for;
 * - `key`: one key (`WATCH_KEYS`, or one printable character);
 * - `type`: text typed into a pattern prompt, one character per write, each written once the
 *   prompt line shows the text so far (` pattern › ` and the text);
 * - `write`, `remove`, `scm`: a change to the work directory, as a fixture's `scm` steps make it;
 * - `captureFile`: the file's text at this point (a relative path), recorded under `json` as
 *   `<path>#<n>` for the n-th capture of that path (B23e Phase 4: the results file an editor
 *   reads after each run);
 * - `exit`: the session ends with this exit code (the last step).
 * @public
 */
export type WatchStep =
  | { readonly waitRun: number }
  | { readonly waitText: string }
  | { readonly key: string }
  | { readonly type: string }
  | { readonly write: Readonly<Record<string, string>> }
  | { readonly remove: readonly string[] }
  | { readonly scm: readonly ScmStep[] }
  | { readonly captureFile: string }
  | { readonly exit: number }

/**
 * A fixture's `watch` field. `argv` is added to Jest's command line and holds `--watch` or
 * `--watchAll`; `capture` lists `runs` (the run log, one entry per run), `transcript` (the terminal
 * as it was left, normalized and cut to `keepLines`), `exitCode` (needs an `exit` step) and
 * `file:<relative path>`. `mask` is `run.mask`'s, over the transcript and the files.
 * `exact` (B23e Phase 4) gives Jest exactly `argv`, as `run.exact` does: no `--config`, `--ci` or
 * output file of the recorder's, the recorder's config is the project's `jest.config.json`, and
 * the recorder adds only a `--reporters` for its run log (the command line's own `--reporters`
 * would replace the config's; so an exact session's own `argv` must name a `--reporters`, which the
 * log reporter's own output never changes: it writes only its file, so no kept line differs).
 * `timeKeys` and `maskKeys` are `run`'s, for `captureFile` steps.
 * @public
 */
export interface FixtureWatch {
  readonly exact?: true
  readonly timeKeys?: readonly string[]
  readonly maskKeys?: readonly string[]
  readonly argv: readonly string[]
  readonly tty: boolean
  readonly steps: readonly WatchStep[]
  readonly capture: readonly string[]
  readonly keepLines?: string
  readonly mask?: readonly string[]
}

/**
 * One step of a fixture's `scm`, run in the work directory. Exactly one key:
 * `git` (any git command's arguments), `commit` (`add -A`, then a commit with this message),
 * `branch` (`checkout -b`), `checkout`, `write` (files, relative path to text) and `remove`
 * (files). A step runner can be reused by any field that lists steps (B23c Phase 3's `watch`).
 * @public
 */
export type ScmStep =
  | { readonly git: readonly string[] }
  | { readonly commit: string }
  | { readonly branch: string }
  | { readonly checkout: string }
  | { readonly write: Readonly<Record<string, string>> }
  | { readonly remove: readonly string[] }

/**
 * A fixture's `scm` field.
 * @public
 */
export interface FixtureScm {
  readonly steps: readonly ScmStep[]
}

/**
 * One entry of a fixture's `before`.
 * @public
 */
export interface FixtureBeforeRun {
  readonly argv: readonly string[]
  /**
   * The time each test file (root-relative path) is given in Jest's perf cache after this run, in
   * ms; `null` removes the file's entry (`internal/perf-cache.ts`).
   */
  readonly timings?: Readonly<Record<string, number | null>>
  /** Files this run leaves that the recorder removes after it (root-relative paths). */
  readonly remove?: readonly string[]
}

/**
 * A fixture's config overlay: a JSON object per runner.
 * @public
 */
export type FixtureConfigOverlay = Readonly<
  Partial<Record<FixtureRunner, Readonly<Record<string, unknown>>>>
>

/**
 * What a black-box run keeps. `capture` lists `exitCode`, `stdout`, `stderr` and `file:<relative
 * path>` (the file's text after the run, `null` when it is not there). `argv` is added to the
 * runner's command line. `keepLines` (a regular-expression source) keeps only the matching lines
 * of `stdout` and `stderr`, and `sortStdout` sorts them, for output whose order or timing a run
 * doesn't fix. A captured stream `keepLines` keeps no line of fails the recording, unless
 * `emptyStreams` lists it.
 * @public
 */
export interface FixtureRun {
  /**
   * `true` runs Jest with exactly `argv.jest`: none of the recorder's own flags (`--config`,
   * `--ci`, `--json`, `--outputFile`), as an editor's command line is. The recorder's config is
   * written as `jest.config.json` in the work directory, where Jest finds it as it finds a
   * project's own. The reserved-flag check is skipped, so the result is read from a `json:` or
   * `file:` capture. Needs `runners: ["jest"]`.
   */
  readonly exact?: true
  /**
   * `'list'` runs `vitest list` in place of `vitest run` (B25g): the recorder passes `--config`
   * and nothing else (no `--reporter`, `--outputFile`), so `argv.vitest` may give `--json`,
   * `--filesOnly` and the filters, and the run's stdout and exit code are what the golden keeps.
   * Needs a fixture that runs only Vitest.
   */
  readonly command?: 'list'
  /**
   * `true` (Vitest only): the recorder adds no reporter of its own, so Vitest runs with its own
   * default `reporters` (`github-actions` beside `default` under `GITHUB_ACTIONS=true`). No
   * results JSON is written, so the golden has no `files`; capture what the run printed.
   */
  readonly defaultReporters?: true
  readonly argv?: Readonly<Partial<Record<FixtureRunner, readonly string[]>>>
  /**
   * `exitCode`, `stdout`, `stderr`, `file:<path>` (the file's text) and `json:<path>` (the file
   * parsed as JSON, under `timeKeys`, the work directory's path as `<root>` and each run of stack
   * frames collapsed to `<frames>`; `null` when the run left none there). `json:stdout` and
   * `json:stderr` parse the stream itself (a tool that reads Jest's `--json` from stdout).
   */
  readonly capture: readonly string[]
  readonly emptyStreams?: readonly ('stdout' | 'stderr')[]
  /**
   * `json:<path>` captures (listed in `capture`) the run may leave unwritten, which record as
   * `null`. Any other `json:` capture whose file is missing fails the recording.
   */
  readonly missingJson?: readonly string[]
  readonly keepLines?: string
  /**
   * `true` records each captured stream and file as the runner wrote it: the work directory's path
   * as `<root>` and `mask` applied, nothing else. Without it the text goes through the recorder's
   * normalization (durations, code frames and stacks reduced), which a comparison of a reporter's
   * whole output cannot allow.
   */
  readonly raw?: true
  /**
   * `true` sorts the kept lines. `'json'` reads the kept lines as one JSON array of strings (Jest's
   * `--listTests --json`) and records its elements sorted, one to a line: a list whose order
   * depends on file sizes and timings is recorded as the set it is. `'project'` groups the kept
   * lines by their leading `[project]` tag, keeping each project's own lines in the order the
   * runner printed them (a line with no tag stays with the tagged line before it): which project
   * lists first is not fixed, but the order inside one is. `'project-json'` is the same for a
   * stream that is one JSON array: its entries are stably sorted by `projectName`.
   */
  readonly sortStdout?: true | 'json' | 'project' | 'project-json'
  /**
   * JSON keys whose number values a `json:` capture records as `"<time>"`: the times and
   * durations of a run, which no two runs share.
   */
  readonly timeKeys?: readonly string[]
  /**
   * Regular-expression sources applied (flags `gm`) to every captured stream, file and JSON
   * string after the work directory's path is `<root>`; each match becomes `<masked>`. For what
   * a run writes that differs between runs and isn't a time (a pid, a timestamp).
   */
  readonly mask?: readonly string[]
  /**
   * JSON keys whose string values a `json:` capture records as `"<masked>"`, wherever they are:
   * Istanbul's per-file `hash` (a digest of the file's coverage, which holds the work directory's
   * path). Anchored to the key, so no other string that happens to look alike is hidden.
   */
  readonly maskKeys?: readonly string[]
  /**
   * The directory, relative to the work directory, the runner is started in (default: the work
   * directory itself, which is the config's `rootDir`). For a run whose process cwd is below the
   * root, as `cd packages/a && jest` with `rootDir: '../..'` is.
   */
  readonly cwd?: string
}

/**
 * The Jest options a fixture may set.
 * @public
 */
export interface JestFixtureConfig {
  readonly roots?: readonly string[]
  readonly unmockedModulePathPatterns?: readonly string[]
}

/**
 * The keys of a fixture's `mockCleanup`: whether each cleanup runs before every test.
 * @public
 */
export type MockCleanup = { readonly [K in MockCleanupStep]?: boolean }

const MOCK_CLEANUP_KEYS = ['clear', 'reset', 'restore', 'unstubEnvs', 'unstubGlobals'] as const
const VITEST_ONLY_CLEANUP_KEYS: readonly string[] = ['unstubEnvs', 'unstubGlobals']

/**
 * A fixture read from disk.
 * @public
 */
export interface Fixture {
  /** Absolute path of the fixture directory. */
  readonly dir: string
  /** `area/behaviour` for a fixture under `fixtures/`, else the directory name. */
  readonly id: string
  readonly manifest: FixtureManifest
  /** Every file in the directory except `fixture.json` and `__goldens__/`, POSIX, sorted. */
  readonly files: readonly string[]
}

/**
 * The name of the directory that holds a fixture's goldens.
 * @public
 */
export const GOLDENS_DIR = '__goldens__'
/**
 * The name of a fixture's manifest.
 * @public
 */
export const MANIFEST_FILE = 'fixture.json'

const KNOWN_KEYS: ReadonlySet<string> = new Set([
  'description',
  'runners',
  'env',
  'nodeFlags',
  'nodeMajors',
  'expectCrash',
  'mockCleanup',
  'packages',
  'jestEsm',
  'vitestProjects',
  'jestTypeScript',
  'jestTransformJs',
  'captureDiff',
  'jestConfig',
  'config',
  'files',
  'run',
  'scm',
  'before',
  'watch',
])

function isFixtureProfile(value: unknown): value is FixtureProfile {
  return FIXTURE_PROFILES.some((profile) => profile === value)
}

/**
 * Validates the text of a `fixture.json`. Every failure is a `HarnessError` with a
 * `HARNESS_FIXTURE_*` code and the offending field in the message.
 * @public
 */
export function parseFixtureManifest(
  text: string,
  source: string = MANIFEST_FILE,
): FixtureManifest {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (cause) {
    throw new HarnessError('HARNESS_FIXTURE_BAD_JSON', `${source} is not valid JSON`, {
      path: source,
      cause,
    })
  }
  if (!isRecord(value)) {
    throw new HarnessError('HARNESS_FIXTURE_BAD_JSON', `${source} must be a JSON object`, {
      path: source,
    })
  }
  for (const key of Object.keys(value)) {
    if (!KNOWN_KEYS.has(key)) {
      throw new HarnessError(
        'HARNESS_FIXTURE_UNKNOWN_KEY',
        `${source}: unknown key "${key}" (expected description, runners, env, nodeFlags, nodeMajors, expectCrash, mockCleanup, packages, jestEsm, vitestProjects, jestTypeScript, jestTransformJs, captureDiff, jestConfig, config, files, run, scm, before, watch)`,
        { path: source },
      )
    }
  }
  const {
    description,
    runners,
    env,
    nodeFlags,
    nodeMajors,
    expectCrash,
    mockCleanup,
    packages,
    jestEsm,
    vitestProjects,
    jestTypeScript,
    jestTransformJs,
    captureDiff,
    jestConfig,
    config,
    files,
    run,
    scm,
    before,
    watch,
  } = value
  if (typeof description !== 'string' || description.trim() === '') {
    throw new HarnessError(
      'HARNESS_FIXTURE_BAD_DESCRIPTION',
      `${source}: "description" must be a non-empty string`,
      { path: source },
    )
  }
  if (!Array.isArray(runners) || runners.length === 0 || !runners.every(isFixtureProfile)) {
    throw new HarnessError(
      'HARNESS_FIXTURE_BAD_RUNNERS',
      `${source}: "runners" must be a non-empty array of ${PROFILE_CHOICES}`,
      { path: source },
    )
  }
  if (new Set(runners).size !== runners.length) {
    throw new HarnessError(
      'HARNESS_FIXTURE_BAD_RUNNERS',
      `${source}: "runners" lists a runner twice`,
      { path: source },
    )
  }
  const parsedFiles = files === undefined ? undefined : parseRunnerFiles(files, runners, source)
  const parsedRun = run === undefined ? undefined : parseRun(run, runners, source)
  if (parsedRun?.exact === true) {
    for (const [file, text] of Object.entries(parsedFiles?.jest ?? {})) {
      if (isJestConfigFile(file, text)) {
        throw new HarnessError(
          'HARNESS_FIXTURE_BAD_RUN',
          `${source}: "run" is "exact", so the recorder's jest.config.json is the project's Jest config, but "files" gives "${file}", another one`,
          { path: source },
        )
      }
    }
  }
  return {
    description,
    runners,
    ...(env === undefined ? {} : { env: parseEnv(env, source) }),
    ...(nodeFlags === undefined ? {} : { nodeFlags: parseNodeFlags(nodeFlags, source) }),
    ...(nodeMajors === undefined
      ? {}
      : { nodeMajors: parseNodeMajors(nodeMajors, runners, source) }),
    ...(expectCrash === undefined
      ? {}
      : { expectCrash: parseExpectCrash(expectCrash, runners, source) }),
    ...(mockCleanup === undefined
      ? {}
      : { mockCleanup: parseMockCleanup(mockCleanup, runners, source) }),
    ...(packages === undefined ? {} : { packages: parsePackages(packages, source) }),
    ...(jestEsm === undefined ? {} : { jestEsm: parseJestEsm(jestEsm, runners, source) }),
    ...(vitestProjects === undefined
      ? {}
      : { vitestProjects: parseVitestProjects(vitestProjects, runners, config, source) }),
    ...(jestTypeScript === undefined
      ? {}
      : {
          jestTypeScript: parseJestTypeScript(
            jestTypeScript,
            runners,
            { jestEsm, jestTransformJs, files },
            source,
          ),
        }),
    ...(jestTransformJs === undefined
      ? {}
      : { jestTransformJs: parseJestTransformJs(jestTransformJs, runners, source) }),
    ...(captureDiff === undefined
      ? {}
      : { captureDiff: parseCaptureDiff(captureDiff, runners, source) }),
    ...(jestConfig === undefined
      ? {}
      : { jestConfig: parseJestConfig(jestConfig, runners, source) }),
    ...(config === undefined
      ? {}
      : {
          config: parseConfigOverlay(config, runners, source, {
            mockCleanup: mockCleanup !== undefined,
            jestConfig: isRecord(jestConfig) ? Object.keys(jestConfig) : [],
            run: run !== undefined,
            vitestProjects: vitestProjects !== undefined,
          }),
        }),
    ...(parsedFiles === undefined ? {} : { files: parsedFiles }),
    ...(parsedRun === undefined ? {} : { run: parsedRun }),
    ...(scm === undefined ? {} : { scm: parseScm(scm, source) }),
    ...(before === undefined
      ? {}
      : { before: parseBefore(before, runners, source, parsedRun?.exact === true) }),
    ...(watch === undefined
      ? {}
      : {
          watch: parseWatch(watch, runners, source, {
            run: run !== undefined,
            before: before !== undefined,
            scm: scm !== undefined,
            reporters: isRecord(config) && isRecord(config.jest) && 'reporters' in config.jest,
          }),
        }),
  }
}

/**
 * Whether a file of a fixture is a Jest configuration: a `jest.config.*` (found before the
 * recorder's own `jest.config.json`) or a `package.json` with a `jest` key (Jest reports several
 * configurations). Under `run.exact` the recorder's config sits where Jest finds it, so a fixture
 * may not bring another.
 * @public
 */
export function isJestConfigFile(file: string, text: string): boolean {
  const name = path.posix.normalize(file)
  if (/^jest\.config\.[^/]+$/.test(name)) return true
  if (name !== 'package.json') return false
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) && Object.hasOwn(parsed, 'jest')
  } catch {
    return false
  }
}

/** The Jest options the recorder writes and a fixture may not override. */
const JEST_RESERVED: readonly string[] = [
  'rootDir',
  'transform',
  'testMatch',
  'testPathIgnorePatterns',
  'testLocationInResults',
  'cacheDirectory',
  'watchman',
  // Projects bring configs of their own, which the recorder doesn't write.
  'projects',
]
/** The Vitest keys (dotted) the recorder writes and a fixture may not override. */
const VITEST_RESERVED: readonly string[] = [
  'root',
  'cacheDir',
  'test.include',
  'test.exclude',
  'test.includeTaskLocation',
  'projects',
  'test.projects',
]
/** The reserved keys a `run` fixture's overlay may set after all: which files the run finds. */
const JEST_DISCOVERY: readonly string[] = ['testMatch', 'testPathIgnorePatterns']
const VITEST_DISCOVERY: readonly string[] = ['test.include', 'test.exclude']
/** What `mockCleanup` and `jestConfig` set, as each runner spells it. */
const JEST_MOCK_CLEANUP_OPTIONS: readonly string[] = ['clearMocks', 'resetMocks', 'restoreMocks']
const VITEST_MOCK_CLEANUP_OPTIONS: readonly string[] = [
  'test.clearMocks',
  'test.mockReset',
  'test.restoreMocks',
  'test.unstubEnvs',
  'test.unstubGlobals',
]

/** Every dotted key path of a JSON object: `{ test: { a: 1 } }` gives `test` and `test.a`. */
function keyPaths(value: Readonly<Record<string, unknown>>, prefix = ''): string[] {
  const out: string[] = []
  for (const [key, inner] of Object.entries(value)) {
    const dotted = prefix === '' ? key : `${prefix}.${key}`
    out.push(dotted)
    if (isRecord(inner)) out.push(...keyPaths(inner, dotted))
  }
  return out
}

/**
 * `config` is a non-empty object from runners the fixture lists to non-empty JSON objects. A key
 * the recorder owns, or one `mockCleanup` or `jestConfig` sets, is refused, so one value never has
 * two sources. Under `vitest-list`, `test.sequence.hooks` is the profile's.
 */
function parseConfigOverlay(
  config: unknown,
  runners: readonly FixtureProfile[],
  source: string,
  owned: {
    readonly mockCleanup: boolean
    readonly jestConfig: readonly string[]
    readonly run: boolean
    readonly vitestProjects: boolean
  },
): FixtureConfigOverlay {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_CONFIG', `${source}: "config" ${reason}`, {
      path: source,
    })
  if (!isRecord(config) || Object.keys(config).length === 0) {
    throw bad('must be a non-empty object from a runner to its options')
  }
  const out: Partial<Record<FixtureRunner, Record<string, unknown>>> = {}
  for (const [runner, overlay] of Object.entries(config)) {
    const known = FIXTURE_RUNNERS.find((name) => name === runner)
    if (known === undefined) throw bad(`names "${runner}", which is not "jest" | "vitest"`)
    if (!runners.some((profile) => runnerOfProfile(profile) === known)) {
      throw bad(`names "${runner}", which "runners" does not list`)
    }
    if (!isRecord(overlay) || Object.keys(overlay).length === 0) {
      throw bad(`must give "${runner}" a non-empty object`)
    }
    // Vitest's options are under `test`; any other value would hide the keys checked below.
    if (known === 'vitest' && 'test' in overlay && !isRecord(overlay.test)) {
      throw bad('must give "vitest.test" an object')
    }
    const paths = keyPaths(overlay)
    // A black-box run finds its own tests: which files a run picks is what it may be about
    // (`discovery/*`), so its overlay sets the discovery options the recorder otherwise writes.
    const reserved =
      known === 'jest'
        ? [
            ...JEST_RESERVED.filter((key) => !owned.run || !JEST_DISCOVERY.includes(key)),
            ...(owned.mockCleanup ? JEST_MOCK_CLEANUP_OPTIONS : []),
            ...owned.jestConfig,
          ]
        : [
            ...VITEST_RESERVED.filter(
              (key) =>
                (!owned.run || !VITEST_DISCOVERY.includes(key)) &&
                (!owned.vitestProjects || key !== 'test.projects'),
            ),
            ...(owned.mockCleanup ? VITEST_MOCK_CLEANUP_OPTIONS : []),
            ...(runners.includes('vitest-list') ? ['test.sequence.hooks'] : []),
          ]
    const taken = paths.find((dotted) => reserved.includes(dotted))
    if (taken !== undefined) {
      throw bad(`sets "${runner}.${taken}", which the recorder or another manifest key sets`)
    }
    out[known] = overlay
  }
  return out
}

/** `files` is a non-empty object from runners the fixture lists to `{ relative path: text }`. */
function parseRunnerFiles(
  files: unknown,
  runners: readonly FixtureProfile[],
  source: string,
): Partial<Record<FixtureRunner, Record<string, string>>> {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_FILES', `${source}: "files" ${reason}`, { path: source })
  if (!isRecord(files) || Object.keys(files).length === 0) {
    throw bad('must be a non-empty object from a runner to its files')
  }
  const out: Partial<Record<FixtureRunner, Record<string, string>>> = {}
  for (const [runner, tree] of Object.entries(files)) {
    const known = FIXTURE_RUNNERS.find((name) => name === runner)
    if (known === undefined) throw bad(`names "${runner}", which is not "jest" | "vitest"`)
    if (!runners.some((profile) => runnerOfProfile(profile) === known)) {
      throw bad(`names "${runner}", which "runners" does not list`)
    }
    if (!isRecord(tree) || Object.keys(tree).length === 0) {
      throw bad(`must give "${runner}" a non-empty object from a relative file to its text`)
    }
    const written: Record<string, string> = {}
    for (const [file, text] of Object.entries(tree)) {
      if (!staysInside(file)) throw bad(`gives "${file}", which is not a relative path inside it`)
      if (typeof text !== 'string') throw bad(`must give "${file}" its text as a string`)
      const normalized = path.posix.normalize(file)
      if (Object.hasOwn(written, normalized)) throw bad(`gives "${normalized}" twice`)
      written[normalized] = text
    }
    out[known] = written
  }
  return out
}

/** What `run.capture` may name besides `file:<path>`. */
const RUN_STREAMS: readonly string[] = ['exitCode', 'stdout', 'stderr']
const RUN_KEYS: readonly string[] = [
  'argv',
  'capture',
  'command',
  'cwd',
  'defaultReporters',
  'emptyStreams',
  'exact',
  'keepLines',
  'mask',
  'maskKeys',
  'missingJson',
  'raw',
  'sortStdout',
  'timeKeys',
]

/**
 * The command-line options `run.argv` may not give, camel-cased: what the recorder passes (the
 * config, the JSON results and where they go, the root) and what `mockCleanup` sets. `-c` and `-r`
 * are the runners' short names for `--config` and Vitest's `--root`.
 */
const OWNED_FLAGS: ReadonlySet<string> = new Set([
  'c',
  'config',
  'json',
  'outputFile',
  'r',
  'root',
  'rootDir',
  'reporter',
  'reporters',
  ...JEST_MOCK_CLEANUP_OPTIONS,
  ...VITEST_MOCK_CLEANUP_OPTIONS.map((option) => option.slice('test.'.length)),
])

/** What the recorder still passes to `vitest list` (`run.command: 'list'`): the config and the root. */
const LIST_OWNED_FLAGS: ReadonlySet<string> = new Set(['c', 'config', 'r', 'root', 'rootDir'])

/**
 * The option an argument sets, camel-cased, without a `no-` prefix, a `=value` or a `.sub` key
 * (`--no-output-file`, `--outputFile.json=x` and `--outputFile` are all `outputFile`); `undefined`
 * for a value.
 */
function optionOf(arg: string): string | undefined {
  const match = /^--?(?:no-)?([^=.]+)/.exec(arg)
  return match?.[1]?.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

/**
 * Whether `arg` adds a text reporter by name: Vitest keeps every `--reporter` the command line
 * gives, so the recorder's `json` stays (`policy/report-default` adds `default` this way).
 */
const addsTextReporter = (arg: string): boolean => /^--reporter=(?!json$)[a-z-]+$/.test(arg)

/**
 * The first argument that sets an option the recorder owns, if any (`run.argv` and `before`).
 * Under `run.exact` the recorder passes no flag of its own, so only the cleanup options
 * `mockCleanup` sets stay owned.
 */
function ownedFlagIn(args: readonly string[], exact = false, list = false): string | undefined {
  return args.find((arg) => {
    const option = optionOf(arg)
    if (option === undefined) return false
    if (exact) return JEST_MOCK_CLEANUP_OPTIONS.includes(option)
    // `vitest list` is given the config alone: the JSON and reporter options are the run's own.
    if (list) return LIST_OWNED_FLAGS.has(option)
    return OWNED_FLAGS.has(option) && !addsTextReporter(arg)
  })
}

/** A `timeKeys` or `maskKeys` list: non-empty, every name a distinct non-empty string. */
function isKeyList(keys: unknown): keys is string[] {
  return (
    Array.isArray(keys) &&
    keys.length > 0 &&
    new Set(keys).size === keys.length &&
    keys.every((key): key is string => typeof key === 'string' && key !== '')
  )
}

/**
 * `run` is `{ capture, argv?, keepLines?, emptyStreams?, sortStdout?, timeKeys?, mask? }`:
 * `capture` a non-empty list of `exitCode`, `stdout`, `stderr`, `file:<relative path>` and
 * `json:<relative path>`, each once; `argv` per listed
 * runner, a list of strings that sets no option the recorder owns (`OWNED_FLAGS`); `keepLines` a
 * regular-expression source; `emptyStreams` the captured streams `keepLines` may keep no line of
 * (else that is a broken run); `sortStdout` `true`, `'json'`, `'project'` or `'project-json'`.
 */
function parseRun(run: unknown, runners: readonly FixtureProfile[], source: string): FixtureRun {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_RUN', `${source}: "run" ${reason}`, { path: source })
  if (!isRecord(run)) throw bad('must be an object with "capture"')
  for (const key of Object.keys(run)) {
    if (!RUN_KEYS.includes(key)) {
      throw bad(`has the unknown key "${key}" (expected ${RUN_KEYS.join(', ')})`)
    }
  }
  const {
    argv,
    capture,
    command,
    cwd,
    defaultReporters,
    emptyStreams,
    exact,
    keepLines,
    mask,
    maskKeys,
    missingJson,
    raw,
    sortStdout,
    timeKeys,
  } = run
  if (
    !Array.isArray(capture) ||
    capture.length === 0 ||
    !capture.every((entry): entry is string => typeof entry === 'string')
  ) {
    throw bad('"capture" must be a non-empty array of strings')
  }
  for (const entry of capture) {
    const file = /^(?:file|json):/.test(entry) ? entry.slice(entry.indexOf(':') + 1) : undefined
    if (file === undefined ? !RUN_STREAMS.includes(entry) : !staysInside(file)) {
      throw bad(
        `"capture" lists "${entry}" (expected exitCode, stdout, stderr, file:<relative path> or json:<relative path>)`,
      )
    }
  }
  if (new Set(capture).size !== capture.length) throw bad('"capture" lists an entry twice')
  const out: {
    argv?: Partial<Record<FixtureRunner, string[]>>
    capture: string[]
    emptyStreams?: ('stdout' | 'stderr')[]
    missingJson?: string[]
    keepLines?: string
    sortStdout?: true | 'json' | 'project' | 'project-json'
    timeKeys?: string[]
    mask?: string[]
    maskKeys?: string[]
    cwd?: string
    raw?: true
    exact?: true
    command?: 'list'
    defaultReporters?: true
  } = { capture }
  if (command !== undefined) {
    if (command !== 'list') throw bad('"command" must be "list" (leave it out for a run)')
    if (runners.some((profile) => runnerOfProfile(profile) !== 'vitest')) {
      throw bad('"command" needs a fixture that runs only Vitest')
    }
    out.command = 'list'
  }
  if (defaultReporters !== undefined) {
    if (defaultReporters !== true)
      throw bad('"defaultReporters" must be true (leave it out for off)')
    if (runners.some((profile) => runnerOfProfile(profile) === 'jest')) {
      throw bad('"defaultReporters" needs a fixture that runs only Vitest')
    }
    out.defaultReporters = true
  }
  if (exact !== undefined) {
    if (exact !== true) throw bad('"exact" must be true (leave it out for off)')
    if (runners.some((profile) => runnerOfProfile(profile) !== 'jest')) {
      throw bad('"exact" needs a fixture that runs only Jest')
    }
    if (!isRecord(argv) || !Array.isArray(argv.jest) || argv.jest.length === 0) {
      throw bad('"exact" needs a non-empty "argv.jest": the arguments Jest is started with')
    }
    out.exact = true
  }
  if (argv !== undefined) {
    if (!isRecord(argv) || Object.keys(argv).length === 0) {
      throw bad('"argv" must be a non-empty object from a runner to its arguments')
    }
    const parsed: Partial<Record<FixtureRunner, string[]>> = {}
    for (const [runner, args] of Object.entries(argv)) {
      const known = FIXTURE_RUNNERS.find((name) => name === runner)
      if (known === undefined || !runners.some((profile) => runnerOfProfile(profile) === known)) {
        throw bad(`"argv" names "${runner}", which is not a runner "runners" lists`)
      }
      if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string')) {
        throw bad(`"argv" must give "${runner}" an array of strings`)
      }
      const owned = ownedFlagIn(args, exact === true, command === 'list')
      if (owned !== undefined) {
        throw bad(`"argv" gives "${owned}" to ${runner}, which the recorder or "mockCleanup" sets`)
      }
      parsed[known] = args
    }
    out.argv = parsed
  }
  if (keepLines !== undefined) {
    if (typeof keepLines !== 'string' || keepLines === '') {
      throw bad('"keepLines" must be a non-empty regular-expression source')
    }
    try {
      new RegExp(keepLines)
    } catch (cause) {
      throw new HarnessError(
        'HARNESS_FIXTURE_BAD_RUN',
        `${source}: "run" "keepLines" is not a regular expression`,
        { path: source, cause },
      )
    }
    out.keepLines = keepLines
  }
  if (emptyStreams !== undefined) {
    if (
      keepLines === undefined ||
      !Array.isArray(emptyStreams) ||
      emptyStreams.length === 0 ||
      new Set(emptyStreams).size !== emptyStreams.length ||
      !emptyStreams.every(
        (name): name is 'stdout' | 'stderr' =>
          (name === 'stdout' || name === 'stderr') && capture.includes(name),
      )
    ) {
      throw bad(
        '"emptyStreams" must list, once each, captured streams "keepLines" may keep no line of',
      )
    }
    out.emptyStreams = emptyStreams
  }
  if (missingJson !== undefined) {
    if (
      !Array.isArray(missingJson) ||
      missingJson.length === 0 ||
      new Set(missingJson).size !== missingJson.length ||
      !missingJson.every(
        (entry): entry is string =>
          typeof entry === 'string' && entry.startsWith('json:') && capture.includes(entry),
      )
    ) {
      throw bad('"missingJson" must list, once each, "json:" entries that "capture" lists')
    }
    out.missingJson = missingJson
  }
  if (raw !== undefined) {
    if (raw !== true) throw bad('"raw" must be true (leave it out for off)')
    out.raw = true
  }
  if (sortStdout !== undefined) {
    if (
      sortStdout !== true &&
      sortStdout !== 'json' &&
      sortStdout !== 'project' &&
      sortStdout !== 'project-json'
    ) {
      throw bad(
        '"sortStdout" must be true, "json", "project" or "project-json" (leave it out for off)',
      )
    }
    out.sortStdout = sortStdout
  }
  if (timeKeys !== undefined) {
    if (!capture.some((entry) => entry.startsWith('json:')) || !isKeyList(timeKeys)) {
      throw bad(
        '"timeKeys" must be a non-empty list of distinct key names, beside a "json:" capture',
      )
    }
    out.timeKeys = timeKeys
  }
  if (mask !== undefined) {
    if (
      !Array.isArray(mask) ||
      mask.length === 0 ||
      !mask.every((source): source is string => typeof source === 'string' && source !== '')
    ) {
      throw bad('"mask" must be a non-empty list of regular-expression sources')
    }
    for (const pattern of mask) {
      try {
        new RegExp(pattern, 'gm')
      } catch (cause) {
        throw new HarnessError(
          'HARNESS_FIXTURE_BAD_RUN',
          `${source}: "run" "mask" has "${pattern}", which is not a regular expression`,
          { path: source, cause },
        )
      }
    }
    out.mask = mask
  }
  if (maskKeys !== undefined) {
    if (!capture.some((entry) => entry.startsWith('json:')) || !isKeyList(maskKeys)) {
      throw bad(
        '"maskKeys" must be a non-empty list of distinct key names, beside a "json:" capture',
      )
    }
    out.maskKeys = maskKeys
  }
  if (cwd !== undefined) {
    if (typeof cwd !== 'string' || cwd === '' || cwd === '.' || !staysInside(cwd)) {
      throw bad('"cwd" must be a relative directory inside the fixture (leave it out for its root)')
    }
    out.cwd = path.posix.normalize(cwd)
  }
  return out
}

const SCM_KEYS: readonly string[] = ['git', 'commit', 'branch', 'checkout', 'write', 'remove']
/** Git's own global options: they would replace the hermetic ones, so a `git` step may not open with one. */
const GIT_GLOBAL_OPTIONS: ReadonlySet<string> = new Set([
  '-c',
  '-C',
  '--git-dir',
  '--work-tree',
  '--exec-path',
  '--config-env',
  '--namespace',
])

/** Whether a relative path is inside the work directory and outside its `.git`. */
function isWorkPath(file: string): boolean {
  return staysInside(file) && path.posix.normalize(file).split('/')[0]?.toLowerCase() !== '.git'
}

/**
 * `scm` is `{ steps: [...] }`; each step has exactly one of `git` (a non-empty list of strings that
 * doesn't open with a git global option), `commit` (a message), `branch` or `checkout` (a ref name,
 * not an option), `write` (a non-empty object from relative paths to text) and `remove` (a
 * non-empty list of relative paths). No path may be in `.git`. Anything else is
 * `HARNESS_FIXTURE_BAD_SCM`.
 * @public
 */
export function parseScm(scm: unknown, source: string): FixtureScm {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_SCM', `${source}: "scm" ${reason}`, { path: source })
  if (!isRecord(scm)) throw bad('must be an object with "steps"')
  for (const key of Object.keys(scm)) {
    if (key !== 'steps') throw bad(`has the unknown key "${key}" (expected steps)`)
  }
  return { steps: parseScmSteps(scm.steps, source, 'scm.steps') }
}

/** The steps of an `scm`-style list: see `parseScm`. `field` names the list in errors. */
export function parseScmSteps(steps: unknown, source: string, field: string): ScmStep[] {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_SCM', `${source}: "${field}" ${reason}`, {
      path: source,
    })
  if (!Array.isArray(steps)) throw bad('must be an array of steps')
  const ref = (value: unknown, kind: string): string => {
    if (typeof value !== 'string' || value === '' || value.startsWith('-')) {
      throw bad(`"${kind}" must be a non-empty name that doesn't start with "-"`)
    }
    return value
  }
  const paths = (list: readonly unknown[], kind: string): string[] =>
    list.map((file) => {
      if (typeof file !== 'string' || !isWorkPath(file)) {
        throw bad(`"${kind}" gives ${JSON.stringify(file)}, which is not a relative path inside it`)
      }
      return path.posix.normalize(file)
    })
  return steps.map((step, index): ScmStep => {
    if (!isRecord(step)) throw bad(`step ${index} must be an object`)
    const keys = Object.keys(step)
    const [key] = keys
    if (keys.length !== 1 || key === undefined || !SCM_KEYS.includes(key)) {
      throw bad(`step ${index} must have exactly one key of ${SCM_KEYS.join(', ')}`)
    }
    const value = step[key]
    switch (key) {
      case 'git': {
        if (
          !Array.isArray(value) ||
          value.length === 0 ||
          !value.every((arg): arg is string => typeof arg === 'string')
        ) {
          throw bad('"git" must be a non-empty array of strings')
        }
        const [first] = value
        if (first !== undefined && GIT_GLOBAL_OPTIONS.has(first.split('=')[0] ?? first)) {
          throw bad(`"git" opens with "${first}", a git option the hermetic environment owns`)
        }
        return { git: value }
      }
      case 'commit': {
        if (typeof value !== 'string' || value === '') throw bad('"commit" must be a message')
        return { commit: value }
      }
      case 'branch':
        return { branch: ref(value, 'branch') }
      case 'checkout':
        return { checkout: ref(value, 'checkout') }
      case 'write': {
        if (!isRecord(value) || Object.keys(value).length === 0) {
          throw bad('"write" must be a non-empty object from relative paths to text')
        }
        const written: Record<string, string> = {}
        for (const [file, text] of Object.entries(value)) {
          const [normalized] = paths([file], 'write')
          if (normalized === undefined) throw bad('"write" gives an empty path')
          if (typeof text !== 'string') throw bad(`"write" must give "${file}" its text`)
          written[normalized] = text
        }
        return { write: written }
      }
      default: {
        if (!Array.isArray(value) || value.length === 0) {
          throw bad('"remove" must be a non-empty array of relative paths')
        }
        return { remove: paths(value, 'remove') }
      }
    }
  })
}

/**
 * `before` is a non-empty array of `{ argv, timings?, remove? }` (`argv` an array of strings that
 * set no option the recorder owns; `timings` a non-empty object of root-relative test paths to a
 * time in ms or `null`; `remove` a non-empty array of root-relative paths), for a fixture that
 * runs only Jest.
 */
function parseBefore(
  before: unknown,
  runners: readonly FixtureProfile[],
  source: string,
  exact: boolean,
): FixtureBeforeRun[] {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_BEFORE', `${source}: "before" ${reason}`, {
      path: source,
    })
  if (runners.some((profile) => runnerOfProfile(profile) !== 'jest')) {
    throw bad('is Jest-only, but "runners" lists another runner')
  }
  if (!Array.isArray(before) || before.length === 0) {
    throw bad('must be a non-empty array of { "argv": [...] }')
  }
  return before.map((entry, index) => {
    if (
      !isRecord(entry) ||
      !('argv' in entry) ||
      Object.keys(entry).some((key) => !BEFORE_KEYS.includes(key))
    ) {
      throw bad(`entry ${index} must be { "argv": [...], "timings"?: {...}, "remove"?: [...] }`)
    }
    const { argv, timings, remove } = entry
    if (!Array.isArray(argv) || !argv.every((arg): arg is string => typeof arg === 'string')) {
      throw bad(`entry ${index} must give "argv" an array of strings`)
    }
    const owned = ownedFlagIn(argv, exact)
    if (owned !== undefined) {
      throw bad(`entry ${index} gives "${owned}", which the recorder or "mockCleanup" sets`)
    }
    return {
      argv,
      ...(timings === undefined ? {} : { timings: parseBeforeTimings(timings, index, bad) }),
      ...(remove === undefined ? {} : { remove: parseBeforeRemove(remove, index, bad) }),
    }
  })
}

const BEFORE_KEYS: readonly string[] = ['argv', 'timings', 'remove']

function parseBeforeTimings(
  timings: unknown,
  index: number,
  bad: (reason: string) => HarnessError,
): Record<string, number | null> {
  if (!isRecord(timings) || Object.keys(timings).length === 0) {
    throw bad(`entry ${index} must give "timings" a non-empty object of test paths to times`)
  }
  const parsed: Record<string, number | null> = {}
  for (const [file, time] of Object.entries(timings)) {
    if (!staysInside(file))
      throw bad(`entry ${index} times "${file}", which is outside the fixture`)
    if (time !== null && (typeof time !== 'number' || !Number.isFinite(time) || time < 0)) {
      throw bad(`entry ${index} gives "${file}" a time that is not null or a number of ms`)
    }
    parsed[file] = time
  }
  return parsed
}

function parseBeforeRemove(
  remove: unknown,
  index: number,
  bad: (reason: string) => HarnessError,
): string[] {
  if (
    !Array.isArray(remove) ||
    remove.length === 0 ||
    !remove.every((file): file is string => typeof file === 'string' && staysInside(file))
  ) {
    throw bad(`entry ${index} must give "remove" a non-empty array of paths inside the fixture`)
  }
  return remove
}

const WATCH_FIELDS: readonly string[] = [
  'argv',
  'capture',
  'exact',
  'keepLines',
  'mask',
  'maskKeys',
  'steps',
  'timeKeys',
  'tty',
]
const WATCH_STEP_KEYS: readonly string[] = [
  'waitRun',
  'waitText',
  'key',
  'type',
  'write',
  'remove',
  'scm',
  'captureFile',
  'exit',
]
/** What `watch.capture` may name besides `file:<path>`. */
const WATCH_CAPTURES: readonly string[] = ['runs', 'transcript', 'exitCode']

/**
 * Whether a watch session's runs reach the run log. Under `--collectTests` Jest schedules every
 * run with `reporters: []` (jest-core 30.5.2 `runJest.ts` L334-L367), so the run log's reporter
 * never hears a run end and the log stays empty. The done plugin still writes: its hook runs from
 * `onComplete`, which `processResults` calls on that path too. The flag is read by Provino's copy
 * of Jest's argument parser, so every form Jest takes (`--no-collect-tests`, `--collectTests false`)
 * reads as Jest reads it.
 */
export function watchWritesRunLog(argv: readonly string[]): boolean {
  return parseJestArgv(argv).collectTests !== true
}

/** Whether a `key` step names a key: one of `WATCH_KEYS`, or one printable character. */
function isWatchKey(value: string): boolean {
  return Object.hasOwn(WATCH_KEYS, value) || /^[\p{L}\p{N}\p{P}\p{S} ]$/u.test(value)
}

function isRegExpSource(pattern: string, flags: string): boolean {
  try {
    new RegExp(pattern, flags)
    return true
  } catch {
    return false
  }
}

/**
 * `watch` is `{ argv, tty, steps, capture, keepLines?, mask? }` (see `FixtureWatch`), in a fixture
 * whose `runners` is `["jest"]` and that has no `run` or `before`. `argv` holds `--watch` or
 * `--watchAll` once and no option the recorder owns, nor `--ci` in any spelling: Jest reads keys
 * only on an interactive terminal, which a CI run is not. On `tty: false` no step types. A `key` is
 * followed by a wait or the end (two keys in one write reach Jest as one keypress), `waitRun` only
 * counts up, `exit` is the last step, an `scm` step needs the fixture's `scm` (its repository),
 * and `exitCode` is captured only after an `exit`. Anything else is `HARNESS_FIXTURE_BAD_WATCH`.
 */
function parseWatch(
  watch: unknown,
  runners: readonly FixtureProfile[],
  source: string,
  others: {
    readonly run: boolean
    readonly before: boolean
    readonly scm: boolean
    readonly reporters: boolean
  },
): FixtureWatch {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_WATCH', `${source}: "watch" ${reason}`, {
      path: source,
    })
  if (runners.length !== 1 || runners[0] !== 'jest') {
    throw bad('is Jest-only: "runners" must be ["jest"]')
  }
  if (others.run) throw bad('records a session of its own and cannot sit beside "run"')
  if (others.before) throw bad('cannot sit beside "before"')
  // The recorder sets the reporters: the default one and the run log beside it.
  if (others.reporters)
    throw bad('cannot sit beside a "config.jest.reporters" (the recorder sets them)')
  if (!isRecord(watch)) throw bad('must be an object with "argv", "tty", "steps" and "capture"')
  for (const key of Object.keys(watch)) {
    if (!WATCH_FIELDS.includes(key)) {
      throw bad(`has the unknown key "${key}" (expected ${WATCH_FIELDS.join(', ')})`)
    }
  }
  const { argv, tty, steps, capture, keepLines, mask, exact, timeKeys, maskKeys } = watch
  if (exact !== undefined && exact !== true)
    throw bad('"exact" must be true (leave it out for off)')
  if (
    !Array.isArray(argv) ||
    !argv.every((arg): arg is string => typeof arg === 'string') ||
    argv.filter((arg) => arg === '--watch' || arg === '--watchAll').length !== 1
  ) {
    throw bad('"argv" must be an array of strings with "--watch" or "--watchAll" once')
  }
  const owned = ownedFlagIn(argv, exact === true)
  if (owned !== undefined) throw bad(`"argv" gives "${owned}", which the recorder sets`)
  // The recorder adds its run log's reporter as `--reporters`, and a command-line `--reporters`
  // replaces the config's, so an exact session that names none would silently lose the config's.
  if (exact === true && !argv.some((arg) => optionOf(arg) === 'reporters')) {
    throw bad(
      '"exact" needs a "--reporters" of its own in "argv": the recorder adds its run log\'s reporter as one, which would replace the config\'s reporters',
    )
  }
  // The recorder puts its done plugin and its ignored directories in the config; a flag would
  // replace them. A fixture's own go in `config.jest`, which the recorder adds to.
  const watchOwned = argv.find((arg) => {
    const option = optionOf(arg)
    return option === 'watchPlugins' || option === 'watchPathIgnorePatterns'
  })
  if (watchOwned !== undefined) {
    throw bad(
      `"argv" gives "${watchOwned}", which the recorder sets (put plugins and patterns in "config.jest")`,
    )
  }
  const ci = argv.find((arg) => optionOf(arg) === 'ci')
  if (ci !== undefined) {
    throw bad(`"argv" gives "${ci}": a watch session is never a CI run (Jest reads no keys there)`)
  }
  if (typeof tty !== 'boolean') throw bad('"tty" must be true or false')
  if (!Array.isArray(steps) || steps.length === 0) throw bad('"steps" must be a non-empty array')
  const parsed = steps.map((step, index) => parseWatchStep(step, index, source, bad))
  let runs = 0
  parsed.forEach((step, index) => {
    const next = parsed[index + 1]
    if (('key' in step || 'type' in step) && !tty) {
      throw bad(`step ${index} types at a session with "tty": false, which reads no keys`)
    }
    if ('key' in step && next !== undefined && ('key' in next || 'type' in next)) {
      throw bad(`step ${index} is a key followed by another key: wait for what it shows first`)
    }
    if ('waitRun' in step) {
      if (step.waitRun < runs) {
        throw bad(`step ${index} waits for run ${step.waitRun} after run ${runs}`)
      }
      runs = step.waitRun
    }
    if ('captureFile' in step && runs === 0) {
      throw bad(
        `step ${index} is "captureFile" before any "waitRun": no run has written a file yet`,
      )
    }
    if ('captureFile' in step && exact !== true) {
      throw bad(
        `step ${index} is "captureFile" without "exact": the recorder gives Jest no output file, so nothing writes one`,
      )
    }
    if ('exit' in step && next !== undefined) {
      throw bad(`step ${index} is "exit", which must be the last step`)
    }
    if ('scm' in step && !others.scm) {
      throw bad(`step ${index} is "scm", but the fixture has no "scm" (no repository)`)
    }
  })
  const last = parsed.at(-1)
  const exits = last !== undefined && 'exit' in last
  if (
    !Array.isArray(capture) ||
    capture.length === 0 ||
    !capture.every((entry): entry is string => typeof entry === 'string')
  ) {
    throw bad('"capture" must be a non-empty array of strings')
  }
  for (const entry of capture) {
    const file = entry.startsWith('file:') ? entry.slice('file:'.length) : undefined
    if (file === undefined ? !WATCH_CAPTURES.includes(entry) : !staysInside(file)) {
      throw bad(
        `"capture" lists "${entry}" (expected runs, transcript, exitCode or file:<relative path>)`,
      )
    }
  }
  if (new Set(capture).size !== capture.length) throw bad('"capture" lists an entry twice')
  if (capture.includes('runs') && !watchWritesRunLog(argv)) {
    throw bad(
      'captures "runs", but "argv" gives "--collectTests", which runs no reporter: the run log stays empty',
    )
  }
  if (capture.includes('exitCode') && !exits) {
    throw bad('captures "exitCode", but the steps do not end with "exit" (the session is killed)')
  }
  const out: {
    argv: string[]
    tty: boolean
    steps: WatchStep[]
    capture: string[]
    keepLines?: string
    mask?: string[]
    exact?: true
    timeKeys?: string[]
    maskKeys?: string[]
  } = { argv, tty, steps: parsed, capture }
  if (exact === true) out.exact = true
  const hasCaptureFile = parsed.some((step) => 'captureFile' in step)
  for (const [name, keys] of [
    ['timeKeys', timeKeys],
    ['maskKeys', maskKeys],
  ] as const) {
    if (keys === undefined) continue
    if (!hasCaptureFile || !isKeyList(keys)) {
      throw bad(
        `"${name}" must be a non-empty list of distinct key names, beside a "captureFile" step`,
      )
    }
    out[name] = keys
  }
  if (keepLines !== undefined) {
    if (typeof keepLines !== 'string' || keepLines === '' || !isRegExpSource(keepLines, '')) {
      throw bad('"keepLines" must be a non-empty regular-expression source')
    }
    if (!capture.includes('transcript')) throw bad('"keepLines" needs "transcript" in "capture"')
    out.keepLines = keepLines
  }
  if (mask !== undefined) {
    if (
      !Array.isArray(mask) ||
      mask.length === 0 ||
      !mask.every(
        (pattern): pattern is string =>
          typeof pattern === 'string' && pattern !== '' && isRegExpSource(pattern, 'gm'),
      )
    ) {
      throw bad('"mask" must be a non-empty list of regular-expression sources')
    }
    out.mask = mask
  }
  return out
}

/** One step of `watch.steps`: see `WatchStep`. */
function parseWatchStep(
  step: unknown,
  index: number,
  source: string,
  bad: (reason: string) => HarnessError,
): WatchStep {
  if (!isRecord(step)) throw bad(`step ${index} must be an object`)
  const keys = Object.keys(step)
  const [key] = keys
  if (keys.length !== 1 || key === undefined || !WATCH_STEP_KEYS.includes(key)) {
    throw bad(`step ${index} must have exactly one key of ${WATCH_STEP_KEYS.join(', ')}`)
  }
  const value = step[key]
  const count = (min: number): number => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > 255) {
      throw bad(`step ${index}: "${key}" must be an integer from ${min} to 255`)
    }
    return value
  }
  const text = (): string => {
    if (typeof value !== 'string' || value === '') {
      throw bad(`step ${index}: "${key}" must be non-empty text`)
    }
    return value
  }
  switch (key) {
    case 'waitRun':
      return { waitRun: count(1) }
    case 'exit':
      return { exit: count(0) }
    case 'waitText':
      return { waitText: text() }
    case 'type': {
      const typed = text()
      // A pattern prompt starts empty and a `type` step only adds characters: that is what lets
      // the recorder tell the prompt's line for the text so far from an earlier, longer one.
      // Backspace, DEL, Escape, Enter and line feed edit or leave the prompt: `key` steps.
      const control = /\p{Cc}/u.exec(typed)
      if (control !== null) {
        throw bad(
          `step ${index}: "type" holds the control character U+${control[0].codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')}, which a "key" step sends ("<backspace>", "<esc>", "<enter>"): "type" only adds characters to a pattern prompt`,
        )
      }
      return { type: typed }
    }
    case 'key': {
      const name = text()
      if (!isWatchKey(name)) {
        throw bad(
          `step ${index}: "key" must be one printable character or one of ${Object.keys(WATCH_KEYS).join(', ')}`,
        )
      }
      return { key: name }
    }
    case 'scm':
      return { scm: parseScmSteps(value, source, `watch.steps[${index}].scm`) }
    case 'captureFile': {
      const file = text()
      if (!staysInside(file))
        throw bad(`step ${index}: "captureFile" must be a relative path inside the work directory`)
      return { captureFile: file }
    }
    default: {
      // `write` and `remove` are the `scm` steps of the same name, which need no repository.
      const [change] = parseScmSteps([{ [key]: value }], source, `watch.steps[${index}]`)
      if (change === undefined || !('write' in change || 'remove' in change)) {
        throw bad(`step ${index}: "${key}" is not a change to the work directory`)
      }
      return change
    }
  }
}

/**
 * `jestConfig` is a non-empty object of `roots` (relative directories inside the fixture, each
 * once) and `unmockedModulePathPatterns` (non-empty strings that are regular expressions), and
 * only means something for a fixture that runs Jest.
 */
function parseJestConfig(
  jestConfig: unknown,
  runners: readonly FixtureProfile[],
  source: string,
): JestFixtureConfig {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_JEST_CONFIG', `${source}: "jestConfig" ${reason}`, {
      path: source,
    })
  if (!runners.includes('jest')) throw bad('is set but "runners" does not list "jest"')
  if (!isRecord(jestConfig) || Object.keys(jestConfig).length === 0) {
    throw bad('must be a non-empty object')
  }
  for (const key of Object.keys(jestConfig)) {
    if (key !== 'roots' && key !== 'unmockedModulePathPatterns') {
      throw bad(`has the unknown key "${key}" (expected roots, unmockedModulePathPatterns)`)
    }
  }
  const { roots, unmockedModulePathPatterns } = jestConfig
  const strings = (name: string, list: unknown): string[] => {
    if (
      !Array.isArray(list) ||
      list.length === 0 ||
      !list.every((s) => typeof s === 'string' && s !== '')
    ) {
      throw bad(`"${name}" must be a non-empty array of non-empty strings`)
    }
    return list as string[]
  }
  let parsedRoots: string[] | undefined
  if (roots !== undefined) {
    parsedRoots = strings('roots', roots).map((dir) => {
      if (!staysInside(dir))
        throw bad(`"roots" lists "${dir}", which is not a directory inside the fixture`)
      return path.posix.normalize(dir)
    })
    if (new Set(parsedRoots).size !== parsedRoots.length)
      throw bad('"roots" lists a directory twice')
  }
  let patterns: string[] | undefined
  if (unmockedModulePathPatterns !== undefined) {
    patterns = strings('unmockedModulePathPatterns', unmockedModulePathPatterns)
    for (const pattern of patterns) {
      try {
        new RegExp(pattern)
      } catch (cause) {
        throw new HarnessError(
          'HARNESS_FIXTURE_BAD_JEST_CONFIG',
          `${source}: "jestConfig" gives "${pattern}", which is not a regular expression`,
          { path: source, cause },
        )
      }
    }
  }
  return {
    ...(parsedRoots === undefined ? {} : { roots: parsedRoots }),
    ...(patterns === undefined ? {} : { unmockedModulePathPatterns: patterns }),
  }
}

/**
 * A one-runner flag of the manifest: `key` must be `expected` (leave it out for off), and only
 * means something for a fixture that runs `runner`. `hint` finishes the first message.
 */
function parseRunnerFlag<T extends true | string>(
  runner: 'jest' | 'vitest',
  value: unknown,
  expected: T,
  key: string,
  code: HarnessErrorCode,
  hint: string,
  runners: readonly FixtureProfile[],
  source: string,
): T {
  if (value !== expected) {
    throw new HarnessError(
      code,
      `${source}: "${key}" must be ${typeof expected === 'string' ? `"${expected}"` : expected} (${hint})`,
      { path: source },
    )
  }
  if (!runners.includes(runner)) {
    throw new HarnessError(
      code,
      `${source}: "${key}" is set but "runners" does not list "${runner}"`,
      { path: source },
    )
  }
  return expected
}

/**
 * `vitestProjects` is `true` or absent: it needs a Vitest runner and a Vitest `config` that sets
 * `test.projects`, so the flag and the key are one decision.
 */
function parseVitestProjects(
  vitestProjects: unknown,
  runners: readonly FixtureProfile[],
  config: unknown,
  source: string,
): true {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_CONFIG', `${source}: "vitestProjects" ${reason}`, {
      path: source,
    })
  if (vitestProjects !== true) throw bad('must be true, or left out for off')
  if (!runners.some((profile) => profile === 'vitest' || profile === 'vitest-list')) {
    throw bad('is set but "runners" does not list "vitest"')
  }
  const test = isRecord(config) && isRecord(config.vitest) ? config.vitest.test : undefined
  if (!isRecord(test) || !Array.isArray(test.projects)) {
    throw bad('is set but config.vitest.test.projects is not a list')
  }
  return true
}

/** `jestEsm` is `true` or absent, and only means something for a fixture that runs Jest. */
function parseJestEsm(jestEsm: unknown, runners: readonly FixtureProfile[], source: string): true {
  return parseRunnerFlag(
    'jest',
    jestEsm,
    true,
    'jestEsm',
    'HARNESS_FIXTURE_BAD_JEST_ESM',
    'leave it out for off',
    runners,
    source,
  )
}

/**
 * `jestTypeScript` is `"babel"`, `"ts-jest"` or absent, and only means something for a fixture
 * that runs Jest. `"ts-jest"` needs the fixture's own `tsconfig.json` and takes neither `jestEsm`
 * nor `jestTransformJs`.
 */
function parseJestTypeScript(
  jestTypeScript: unknown,
  runners: readonly FixtureProfile[],
  parsed: { readonly jestEsm: unknown; readonly jestTransformJs: unknown; readonly files: unknown },
  source: string,
): JestTypeScript {
  const bad = (reason: string): HarnessError =>
    new HarnessError(
      'HARNESS_FIXTURE_BAD_JEST_TYPESCRIPT',
      `${source}: "jestTypeScript" ${reason}`,
      {
        path: source,
      },
    )
  if (jestTypeScript !== 'ts-jest') {
    return parseRunnerFlag(
      'jest',
      jestTypeScript,
      'babel',
      'jestTypeScript',
      'HARNESS_FIXTURE_BAD_JEST_TYPESCRIPT',
      '"ts-jest" for ts-jest, or leave it out for the recorder\'s transformer',
      runners,
      source,
    )
  }
  if (!runners.includes('jest')) throw bad('is set but "runners" does not list "jest"')
  if (parsed.jestEsm !== undefined || parsed.jestTransformJs !== undefined) {
    throw bad('is "ts-jest", which takes neither "jestEsm" nor "jestTransformJs"')
  }
  const jestFiles = isRecord(parsed.files) ? parsed.files.jest : undefined
  if (!isRecord(jestFiles) || !('tsconfig.json' in jestFiles)) {
    throw bad('is "ts-jest", so "files.jest" must give the fixture\'s tsconfig.json')
  }
  return 'ts-jest'
}

/** `jestTransformJs` is `true` or absent, and only means something for a fixture that runs Jest. */
function parseJestTransformJs(
  jestTransformJs: unknown,
  runners: readonly FixtureProfile[],
  source: string,
): true {
  return parseRunnerFlag(
    'jest',
    jestTransformJs,
    true,
    'jestTransformJs',
    'HARNESS_FIXTURE_BAD_JEST_TRANSFORM_JS',
    'leave it out for off',
    runners,
    source,
  )
}

/** `captureDiff` is `true` or absent, and only means something for a fixture that runs Vitest. */
function parseCaptureDiff(
  captureDiff: unknown,
  runners: readonly FixtureProfile[],
  source: string,
): true {
  return parseRunnerFlag(
    'vitest',
    captureDiff,
    true,
    'captureDiff',
    'HARNESS_FIXTURE_BAD_CAPTURE_DIFF',
    'leave it out for off',
    runners,
    source,
  )
}

/** A package name as npm spells it: `name` or `@scope/name`, lowercase, no path tricks. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/

/**
 * Whether a relative POSIX path names a file inside its directory: no `..` segment, no root, no
 * backslash, and not a directory (no trailing `/`). `..foo` is a file name, not a way out.
 */
export function staysInside(file: string): boolean {
  if (
    file === '' ||
    file.includes('\\') ||
    file.includes('\0') ||
    file.startsWith('/') ||
    file.endsWith('/')
  )
    return false
  const normalized = path.posix.normalize(file)
  return (
    normalized !== '.' &&
    normalized !== '..' &&
    !normalized.startsWith('../') &&
    !file.split('/').includes('..')
  )
}

/**
 * `packages` is a non-empty object from package names to non-empty objects from relative file
 * paths to source text. A name or a file that would leave its directory is refused, so is a
 * directory path (a trailing `/`), two spellings of one file (`./x.js` and `x.js`), and a package
 * with no `package.json`: without one a package inherits `"type": "module"` from this package, so
 * Node and Vitest read its `index.js` as ES modules where Jest reads CommonJS. The files are kept
 * under their normalized path.
 */
function parsePackages(packages: unknown, source: string): Record<string, Record<string, string>> {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_PACKAGES', `${source}: "packages" ${reason}`, {
      path: source,
    })
  if (!isRecord(packages) || Object.keys(packages).length === 0) {
    throw bad('must be a non-empty object from a package name to its files')
  }
  const out: Record<string, Record<string, string>> = {}
  for (const [name, files] of Object.entries(packages)) {
    if (!PACKAGE_NAME.test(name)) {
      throw bad(`names "${name}", which is not a package name (\`name\` or \`@scope/name\`)`)
    }
    if (!isRecord(files) || Object.keys(files).length === 0) {
      throw bad(`must give "${name}" a non-empty object from a relative file to its source`)
    }
    const installed: Record<string, string> = {}
    for (const [file, text] of Object.entries(files)) {
      if (!staysInside(file)) {
        throw bad(`gives "${name}" the file "${file}", which is not a relative path inside it`)
      }
      if (typeof text !== 'string') {
        throw bad(`must give "${name}/${file}" its source as a string`)
      }
      const normalized = path.posix.normalize(file)
      if (Object.hasOwn(installed, normalized)) {
        throw bad(
          `gives "${name}" the file "${normalized}" twice (as "${file}" and another spelling)`,
        )
      }
      installed[normalized] = text
    }
    if (!Object.hasOwn(installed, 'package.json')) {
      throw bad(
        `must give "${name}" a "package.json": without one it inherits this package's "type"`,
      )
    }
    out[name] = installed
  }
  return out
}

/**
 * `mockCleanup` is a non-empty object of the five neutral names to booleans. `unstubEnvs` and
 * `unstubGlobals` have no Jest option, so a fixture that lists `jest` cannot set them.
 */
function parseMockCleanup(
  mockCleanup: unknown,
  runners: readonly FixtureProfile[],
  source: string,
): MockCleanup {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_MOCK_CLEANUP', `${source}: "mockCleanup" ${reason}`, {
      path: source,
    })
  if (!isRecord(mockCleanup) || Object.keys(mockCleanup).length === 0) {
    throw bad(`must be a non-empty object with keys from ${MOCK_CLEANUP_KEYS.join(', ')}`)
  }
  const cleanup: { -readonly [K in keyof MockCleanup]: MockCleanup[K] } = {}
  for (const [key, flag] of Object.entries(mockCleanup)) {
    const known = MOCK_CLEANUP_KEYS.find((name) => name === key)
    if (known === undefined) {
      throw bad(`has unknown key "${key}" (expected ${MOCK_CLEANUP_KEYS.join(', ')})`)
    }
    if (typeof flag !== 'boolean') throw bad(`must give "${key}" true or false`)
    if (VITEST_ONLY_CLEANUP_KEYS.includes(key) && runners.includes('jest')) {
      throw bad(`sets "${key}", which Jest has no option for, but "runners" lists "jest"`)
    }
    cleanup[known] = flag
  }
  return cleanup
}

function parseEnv(env: unknown, source: string): Record<string, string | null> {
  if (!isRecord(env) || !Object.values(env).every((v) => typeof v === 'string' || v === null)) {
    throw new HarnessError(
      'HARNESS_FIXTURE_BAD_ENV',
      `${source}: "env" must be an object of string values (or null, to remove a variable)`,
      { path: source },
    )
  }
  const stringEnv: Record<string, string | null> = {}
  for (const [name, entry] of Object.entries(env)) {
    if (typeof entry === 'string' || entry === null) stringEnv[name] = entry
  }
  return stringEnv
}

/** `nodeFlags` is a non-empty array of `--flag` strings (no script, no `-e`, no `--require`). */
function parseNodeFlags(nodeFlags: unknown, source: string): readonly string[] {
  if (
    !Array.isArray(nodeFlags) ||
    nodeFlags.length === 0 ||
    !nodeFlags.every(
      (flag) =>
        typeof flag === 'string' &&
        /^--[a-z][a-z0-9-]*(=\S+)?$/.test(flag) &&
        !/^--(require|import|eval|print|input-type|experimental-loader|loader)\b/.test(flag),
    )
  ) {
    throw new HarnessError(
      'HARNESS_FIXTURE_BAD_NODE_FLAGS',
      `${source}: "nodeFlags" must be a non-empty array of node flags such as "--harmony-temporal" (not --require, --import, --eval or a loader)`,
      { path: source },
    )
  }
  return nodeFlags
}

/**
 * `nodeMajors` is a non-empty object from profiles of the fixture's own `runners` to a non-empty
 * array of Node major versions.
 */
function parseNodeMajors(
  nodeMajors: unknown,
  runners: readonly FixtureProfile[],
  source: string,
): Partial<Record<FixtureProfile, readonly number[]>> {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_NODE_MAJORS', `${source}: "nodeMajors" ${reason}`, {
      path: source,
    })
  if (!isRecord(nodeMajors) || Object.keys(nodeMajors).length === 0) {
    throw bad('must be a non-empty object from a profile to the Node majors it is checked on')
  }
  const majors: Partial<Record<FixtureProfile, readonly number[]>> = {}
  for (const [profile, list] of Object.entries(nodeMajors)) {
    if (!isFixtureProfile(profile)) throw bad(`names "${profile}", which is not ${PROFILE_CHOICES}`)
    if (!runners.includes(profile)) throw bad(`names "${profile}", which "runners" does not list`)
    if (
      !Array.isArray(list) ||
      list.length === 0 ||
      !list.every((major) => Number.isInteger(major) && major > 0)
    ) {
      throw bad(`must give "${profile}" a non-empty array of Node majors such as [24]`)
    }
    majors[profile] = list
  }
  return majors
}

/** The Node major this process runs on. */
export const NODE_MAJOR: number = Number.parseInt(process.versions.node, 10)

/**
 * Whether a fixture's golden for `profile` is checked on `nodeMajor`: the profile is one of its
 * `runners`, and its `nodeMajors` (if it has any for the profile) lists the major.
 */
export function checkedOnNode(
  manifest: FixtureManifest,
  profile: FixtureProfile,
  nodeMajor: number = NODE_MAJOR,
): boolean {
  if (!manifest.runners.includes(profile)) return false
  return manifest.nodeMajors?.[profile]?.includes(nodeMajor) ?? true
}

/**
 * Why a fixture's golden for `profile` is not checked on `nodeMajor`, in one wording for the
 * recorder and the corpus tests ("checked on Node 24 only (this is 26)"); `false` when it is
 * checked.
 */
export function notCheckedOnNodeReason(
  manifest: FixtureManifest,
  profile: FixtureProfile,
  nodeMajor: number = NODE_MAJOR,
): string | false {
  if (checkedOnNode(manifest, profile, nodeMajor)) return false
  return `checked on Node ${manifest.nodeMajors?.[profile]?.join(', ')} only (this is ${nodeMajor})`
}

/**
 * `expectCrash` is a non-empty object from profiles of the fixture's own `runners` to the text
 * their crash must show.
 */
function parseExpectCrash(
  expectCrash: unknown,
  runners: readonly FixtureProfile[],
  source: string,
): Partial<Record<FixtureProfile, string>> {
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_EXPECT_CRASH', `${source}: "expectCrash" ${reason}`, {
      path: source,
    })
  if (!isRecord(expectCrash) || Object.keys(expectCrash).length === 0) {
    throw bad('must be a non-empty object from a profile to the text its crash message contains')
  }
  const causes: Partial<Record<FixtureProfile, string>> = {}
  for (const [profile, cause] of Object.entries(expectCrash)) {
    if (!isFixtureProfile(profile)) {
      throw bad(`names "${profile}", which is not ${PROFILE_CHOICES}`)
    }
    if (!runners.includes(profile)) throw bad(`names "${profile}", which "runners" does not list`)
    if (typeof cause !== 'string' || cause.trim() === '') {
      throw bad(`must give "${profile}" a non-empty string to look for in the crash message`)
    }
    causes[profile] = cause
  }
  return causes
}

/**
 * Which runners run a test file, by its name: `a.test.ts` runs under every runner,
 * `a.jest.test.ts` under Jest only, `a.vitest.test.ts` under Vitest only. Any other file is a
 * support file and returns `undefined`.
 * @public
 */
export function runnersForTestFile(file: string): readonly FixtureRunner[] | undefined {
  const base = path.posix.basename(file)
  if (base.endsWith('.jest.test.ts')) return ['jest']
  if (base.endsWith('.vitest.test.ts')) return ['vitest']
  if (base.endsWith('.test.ts')) return FIXTURE_RUNNERS
  return undefined
}

/**
 * The test files a profile runs, from a fixture's file list. A profile runs the files of its
 * runner: `vitest-list` runs what `vitest` runs.
 * @public
 */
export function testFilesFor(files: readonly string[], profile: FixtureProfile): readonly string[] {
  const runner = runnerOfProfile(profile)
  return files.filter((file) => runnersForTestFile(file)?.includes(runner) === true)
}

/** Every file a fixture hands the runner: all but the manifest and what the recorder writes. */
function listFiles(dir: string): Promise<string[]> {
  return walkFiles(dir, {
    skipDir: (relative) => path.posix.basename(relative) === GOLDENS_DIR || isNodeModules(relative),
    keep: (relative) => relative !== MANIFEST_FILE,
  })
}

/**
 * The directory fixtures live in, `packages/harness/fixtures/`.
 * @public
 */
export function defaultFixturesRoot(): string {
  return path.resolve(import.meta.dirname, '..', 'fixtures')
}

/**
 * Reads a fixture directory: validates `fixture.json`, lists its files, and checks every listed
 * runner has a test file.
 * @public
 */
export async function readFixture(
  dir: string,
  fixturesRoot: string = defaultFixturesRoot(),
): Promise<Fixture> {
  const absolute = path.resolve(dir)
  const manifestPath = path.join(absolute, MANIFEST_FILE)
  let text: string
  try {
    text = await readFile(manifestPath, 'utf8')
  } catch (cause) {
    throw new HarnessError('HARNESS_FIXTURE_NOT_FOUND', `no ${MANIFEST_FILE} in ${absolute}`, {
      path: absolute,
      cause,
    })
  }
  const manifest = parseFixtureManifest(text, manifestPath)
  const files = await listFiles(absolute)
  for (const profile of manifest.runners) {
    if (testFilesFor(files, profile).length === 0) {
      const runner = runnerOfProfile(profile)
      throw new HarnessError(
        'HARNESS_FIXTURE_NO_TESTS',
        `${absolute} lists "${profile}" but has no test file for it (*.test.ts or *.${runner}.test.ts)`,
        { path: absolute },
      )
    }
  }
  return { dir: absolute, id: await fixtureId(absolute, fixturesRoot), manifest, files }
}

/**
 * `area/behaviour` for a fixture under `fixturesRoot`, else the directory name. Both paths go
 * through `realpath` first: the id is written into the golden as `suite` and names the recorder's
 * work directory, so a symlink, `/tmp` against `/private/tmp` or a differently cased spelling must
 * not turn it into the bare directory name.
 */
async function fixtureId(dir: string, fixturesRoot: string): Promise<string> {
  const [real, root] = await Promise.all([
    realpath(dir),
    realpath(fixturesRoot).catch((cause: unknown) => {
      // No fixtures root, so nothing is under it.
      if (isNotFound(cause)) return undefined
      throw cause
    }),
  ])
  if (root === undefined) return path.basename(real)
  const relative = path.relative(root, real)
  return relative.startsWith('..') ? path.basename(real) : relative.split(path.sep).join('/')
}

/**
 * Finds every fixture directory (one with a `fixture.json`) under a root, sorted by path.
 * @public
 */
export async function findFixtures(root: string = defaultFixturesRoot()): Promise<string[]> {
  const base = path.resolve(root)
  const manifests = await walkFiles(base, {
    skipDir: isNodeModules,
    keep: (relative) => path.posix.basename(relative) === MANIFEST_FILE,
  })
  const dirs = manifests.map((manifest) => path.posix.dirname(manifest))
  // A fixture's own subdirectories are not searched: a manifest inside one belongs to the fixture.
  const isNested = (dir: string): boolean =>
    dirs.some((parent) => parent !== dir && (parent === '.' || dir.startsWith(`${parent}/`)))
  return dirs
    .filter((dir) => !isNested(dir))
    .map((dir) => path.join(base, dir))
    .toSorted(compareStrings)
}

/**
 * Turns the directories named on the command line into fixture directories: a fixture itself, or a
 * directory with fixtures under it (`fixtures/runtime`). The result is in argument order, sorted
 * within each argument, without repeats. An argument with no `fixture.json` in or under it is
 * `HARNESS_FIXTURE_NOT_FOUND`.
 * @public
 */
export async function resolveFixtureDirs(args: readonly string[]): Promise<string[]> {
  const found = new Set<string>()
  for (const arg of args) {
    const root = path.resolve(arg)
    let dirs: string[]
    try {
      dirs = await findFixtures(root)
    } catch (cause) {
      if (!isNotFound(cause)) throw cause
      dirs = []
    }
    if (dirs.length === 0) {
      throw new HarnessError(
        'HARNESS_FIXTURE_NOT_FOUND',
        `no ${MANIFEST_FILE} in or under ${root}`,
        {
          path: root,
        },
      )
    }
    for (const dir of dirs) found.add(dir)
  }
  return [...found]
}
