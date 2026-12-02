// `provino vitest <vitest arguments>` (T11.16, B25g): the Vitest command line, parsed by the Vitest
// dialect's own parser (a rebuild of cac's grammar), layered over the projects the Vitest config
// reader finds, run by the same coordinator as `provino run`, and ended with Vitest's exit codes.
// It runs once, as `vitest run` does: `watch` and `--watch` are refused (D175).

import { availableParallelism } from 'node:os'
import { type ResolvedProject, resolveNeutralProject } from '@provino/config'
import {
  readVitestConfig,
  type VitestArgv,
  VitestCliError,
  VitestConfigError,
  vitestArgvToTestConfig,
  vitestCli,
  vitestEnvironmentRef,
  vitestFileOrder,
  vitestNodeDialect,
  vitestSequenceOf,
} from '@provino/dialect-vitest/node'
import type {
  VitestGitHubActionsOptions,
  VitestJUnitOptions,
  VitestListedFile,
} from '@provino/dialect-vitest/results'
import {
  discoverProject,
  OrchestratorError,
  resolveLocations,
  type ShardSpec,
  selectFiles,
} from '@provino/orchestrator'
import type { TextSink } from '@provino/reporters'
import type { Diagnostic, EnvironmentRef, NeutralProject, RunRequest } from '@provino/types'
import type { ReporterChoice } from '../types.ts'
import { usageMessage } from './describe.ts'
import { type ExecuteOptions, executeProject } from './execute.ts'
import type { VitestReporterEntry } from './vitest-reporters.ts'

/**
 * Where the command reads and writes.
 * @internal
 */
export interface VitestCommandIo {
  readonly stdout: TextSink
  readonly stderr: NodeJS.WritableStream
  readonly cwd: string
  /** Reporters in place of the ones the command line and the config name (a test's collector). */
  readonly reporters?: readonly ReporterChoice[]
  /** What the reporters read for the terminal, CI, an agent and colour. Default: `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Aborted by the first SIGINT or SIGTERM: the run ends 130 or 143. */
  readonly signal?: AbortSignal
  /** Aborted by the second signal: every worker is killed at once. */
  readonly forceSignal?: AbortSignal
}

/**
 * Every error Vitest's CLI ends on is the dialect's `orchestrator.exitCodes.usage` (1:
 * `process.exitCode = 1`, cli-api.ts; `cli/unknown-flag`).
 */
const VITEST_ERROR_EXIT: number = usageExitCode()

function usageExitCode(): number {
  const { policy } = vitestNodeDialect
  return (typeof policy === 'function' ? undefined : policy.orchestrator?.exitCodes?.usage) ?? 1
}

/**
 * The variables Vitest's CLI sets before it reads a config (`prepareVitest`, cli-api.ts L234-L236).
 * Set on this process, so a config, a global setup and every worker see them (`cli/vitest-env`).
 * @internal
 */
export function setVitestEnv(env: NodeJS.ProcessEnv): void {
  env.TEST = 'true'
  env.VITEST = 'true'
  env.NODE_ENV ??= 'test'
}

/** What Vitest's pool gives its workers alone (pool.ts L256-L262; a run is `RUN`, D175). */
const VITEST_WORKER_ENV: Readonly<Record<string, string>> = { VITEST_MODE: 'RUN' }

/** Vitest's reporter names that D173 maps onto Provino's own text (the human text is not reproduced). */
const TEXT_REPORTERS: Readonly<Record<string, ReporterChoice | null>> = {
  // `null`: Provino's own choice for the terminal (`provino`, `agent` or plain lines, D135).
  default: null,
  verbose: 'verbose',
  dot: 'dot',
}

/** Vitest's built-in reporter names Provino refuses by name, with why. */
const REFUSED_REPORTERS: Readonly<Record<string, string>> = {
  tap: 'not supported under provino vitest',
  'tap-flat': 'not supported under provino vitest',
  'hanging-process': 'not supported under provino vitest',
  blob: 'not supported under provino vitest (provino run and provino jest write blob reports)',
  html: 'not supported: @vitest/ui is not run',
  tree: 'not supported under provino vitest',
}

/**
 * The options Provino applies for each of Vitest's reporters it builds: every option of
 * `JUnitOptions` and `GithubActionsReporterOptions` at v5.0.5 (junit.ts L51-L130,
 * github-actions.ts L15-L27).
 */
const VITEST_REPORTER_OPTIONS = {
  junit: [
    'outputFile',
    'stdout',
    'classnameTemplate',
    'titleTemplate',
    'suiteNameTemplate',
    'ancestorSeparator',
    'suiteName',
    'includeConsoleOutput',
    'addFileAttribute',
    'hostname',
    'stackTrace',
  ],
  'github-actions': ['onWritePath', 'displayAnnotations', 'jobSummary'],
} as const satisfies {
  readonly junit: readonly (keyof VitestJUnitOptions)[]
  readonly 'github-actions': readonly (keyof VitestGitHubActionsOptions)[]
}

class VitestCommandError extends Error {}

/**
 * The project with its `environment` resolved as Vitest 5.0.5's `loadEnvironment` resolves it
 * (`vitestEnvironmentRef`: `node`, `jsdom` over the project's own jsdom, the vendored `happy-dom`
 * and `edge-runtime` setups, a `vitest-environment-<name>` package or a path), the same refs a
 * file's docblock gets from the dialect's `environmentResolver`. Provino's own `ENVIRONMENTS` serve
 * `provino run`: a Vitest project's `jsdom` through them and a docblock's through the dialect
 * could load two copies of jsdom.
 */
function withVitestEnvironment(neutral: NeutralProject): {
  readonly project: NeutralProject
  readonly environments: Readonly<Record<string, Omit<EnvironmentRef, 'options'>>>
} {
  const { name, resolverOptions } = neutral.environment
  let ref: EnvironmentRef
  try {
    ref = vitestEnvironmentRef(name, resolverOptions ?? {}, neutral.rootDir)
  } catch (cause) {
    throw new VitestCommandError(cause instanceof Error ? cause.message : String(cause))
  }
  return {
    project: { ...neutral, environment: { ...neutral.environment, options: ref.options } },
    environments: { [name]: { module: ref.module, export: ref.export } },
  }
}

function report(diagnostics: readonly Diagnostic[], stderr: NodeJS.WritableStream): boolean {
  let failed = false
  for (const diagnostic of diagnostics) {
    const label = diagnostic.level === 'error' ? 'error' : 'warning'
    if (diagnostic.level === 'error') failed = true
    stderr.write(`Provino: ${label}: ${diagnostic.message}\n`)
  }
  return failed
}

/** A reporter entry of `--reporter` or `test.reporters`: its name and the keys of its options. */
function reporterEntry(
  entry: unknown,
): { readonly name: string; readonly options: Rec } | { readonly instance: Rec } {
  if (typeof entry === 'string') return { name: entry, options: {} }
  // A reporter object or instance placed in the config (the config loads here, in the coordinator).
  if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
    return { instance: entry as Rec }
  }
  if (Array.isArray(entry) && typeof entry[0] === 'string') {
    const options: unknown = entry[1]
    return {
      name: entry[0],
      options: typeof options === 'object' && options !== null ? (options as Rec) : {},
    }
  }
  throw new VitestCommandError('a reporter class or function is not supported under provino vitest')
}

type Rec = Readonly<Record<string, unknown>>

/** Whether `test.sequence` names a `sequencer` of its own. */
const namesSequencer = (sequence: unknown): boolean =>
  typeof sequence === 'object' && sequence !== null && 'sequencer' in sequence

/** A reporter that takes options Provino doesn't apply: refused by name. */
function refuseOptions(name: string, options: Rec, allowed: readonly string[]): void {
  const keys = Object.keys(options).filter((key) => !allowed.includes(key))
  if (keys.length > 0) {
    throw new VitestCommandError(`the reporter "${name}" takes no options here: ${keys.join(', ')}`)
  }
}

interface ReporterPlan {
  /** The text reporters, or `undefined` for Provino's own choice. */
  readonly text: readonly ReporterChoice[] | undefined
  readonly json: boolean
  /** The json reporter's own `outputFile`, which comes before `test.outputFile` (JsonReporter). */
  readonly jsonOutputFile?: string
  /** Vitest's own reporters: `junit`, `github-actions`, modules and instances, in their order. */
  readonly vitest: readonly VitestReporterEntry[]
}

/**
 * `--reporter` over `test.reporters` (the command line replaces the config's list, as in Vitest).
 * With neither, Vitest's default list adds `github-actions` under `GITHUB_ACTIONS=true`
 * (defaults.ts L108-L111, `cli/vitest-github-actions-default`).
 */
function reporterPlan(
  cli: unknown,
  config: unknown,
  env: Readonly<Record<string, string | undefined>>,
): ReporterPlan {
  const given = cli ?? config
  // A name, a `[name, options]` pair, or a list of either.
  const pair =
    Array.isArray(given) &&
    given.length === 2 &&
    typeof given[0] === 'string' &&
    typeof given[1] === 'object' &&
    given[1] !== null &&
    !Array.isArray(given[1])
  const list: readonly unknown[] =
    given === undefined ? [] : pair || !Array.isArray(given) ? [given] : given
  if (list.length === 0) {
    const vitest: readonly VitestReporterEntry[] =
      env.GITHUB_ACTIONS === 'true' ? [{ kind: 'github-actions', options: {} }] : []
    return { text: undefined, json: false, vitest }
  }
  const text: ReporterChoice[] = []
  const vitest: VitestReporterEntry[] = []
  let implicit = false
  let json = false
  let jsonOutputFile: string | undefined
  for (const entry of list) {
    const parsed = reporterEntry(entry)
    if ('instance' in parsed) {
      vitest.push({ kind: 'instance', reporter: parsed.instance })
      continue
    }
    const { name, options } = parsed
    if (name === 'junit' || name === 'github-actions') {
      refuseOptions(name, options, VITEST_REPORTER_OPTIONS[name])
      vitest.push(
        name === 'junit' ? { kind: 'junit', options } : { kind: 'github-actions', options },
      )
      continue
    }
    if (name === 'json') {
      refuseOptions(name, options, ['outputFile'])
      json = true
      if (typeof options.outputFile === 'string') jsonOutputFile = options.outputFile
      continue
    }
    if (Object.hasOwn(TEXT_REPORTERS, name)) {
      refuseOptions(name, options, [])
      const choice = TEXT_REPORTERS[name]
      if (choice === null || choice === undefined) implicit = true
      else text.push(choice)
      continue
    }
    const refused = REFUSED_REPORTERS[name]
    if (refused !== undefined) throw new VitestCommandError(`the reporter "${name}" is ${refused}`)
    // Any other name is a module: a path from the root or a package (`createReporters`).
    vitest.push({ kind: 'module', specifier: name, options })
  }
  return {
    text: implicit && text.length === 0 ? undefined : text,
    json,
    ...(jsonOutputFile === undefined ? {} : { jsonOutputFile }),
    vitest,
  }
}

/** `--shard=<index>/<count>`, checked as `resolveConfig` does (resolveConfig.ts L351-L368). */
function shardOf(value: unknown): ShardSpec | undefined {
  if (value === undefined || value === false) return undefined
  const [indexString = '', countString = ''] = String(value).split('/')
  const index = Math.abs(Number.parseInt(indexString, 10))
  const count = Math.abs(Number.parseInt(countString, 10))
  if (Number.isNaN(count) || count <= 0) {
    throw new VitestCommandError('--shard <count> must be a positive number')
  }
  if (Number.isNaN(index) || index <= 0 || index > count) {
    throw new VitestCommandError('--shard <index> must be a positive number less then <count>')
  }
  return { index, count }
}

/** `maxWorkers` as a count: a percentage of the machine's cores, as Vitest's `resolveConfig`. */
function maxWorkersOf(value: unknown, fileParallelism: unknown): number | undefined {
  if (fileParallelism === false) return 1
  if (typeof value === 'number' && value > 0) return Math.floor(value)
  if (typeof value === 'string' && value.endsWith('%')) {
    const share = Number.parseFloat(value) / 100
    return Math.max(1, Math.floor(availableParallelism() * share))
  }
  return undefined
}

/**
 * `includeTaskLocation`, the command line over the config (`--includeTaskLocation=false` turns a
 * config's `true` off). A `file:line` filter needs it (`specifications.ts` L40-L49: Vitest's own text).
 */
function includeTaskLocationOf(cli: unknown, config: unknown): boolean {
  return typeof cli === 'boolean' ? cli : config === true
}

/** `IncludeTaskLocationDisabledError` (errors.ts L38-L45) and `LocationFilterFileNotFoundError` (L26-L36). */
const LOCATION_DISABLED =
  'Received line number filters while `includeTaskLocation` option is disabled'
const locationNotFound = (file: string): string =>
  `Couldn't find file ${file}. Note when specifying the test location you have to specify the full test filename.`

/**
 * `--project` names as `matchesProjectFilter` reads them (resolveConfig.ts L1258-L1287): `*`
 * wildcards and no case (`wildcardPatternToRegExp`), a `!` pattern leaves its names out, and with
 * no positive pattern every other project stays.
 * @internal
 */
export function chooseProjects(
  projects: readonly NeutralProject[],
  patterns: unknown,
): readonly NeutralProject[] {
  if (patterns === undefined) return projects
  const list = (Array.isArray(patterns) ? patterns : [patterns]).map(String)
  const wildcard = (pattern: string): RegExp =>
    new RegExp(
      `^${pattern
        .split('*')
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*')}$`,
      'i',
    )
  const excluded = list.filter((p) => p.startsWith('!')).map((p) => wildcard(p.slice(1)))
  const positive = list.filter((p) => !p.startsWith('!')).map(wildcard)
  const chosen = projects.filter(
    ({ name }) =>
      !excluded.some((m) => m.test(name)) &&
      (positive.length === 0 || positive.some((m) => m.test(name))),
  )
  if (chosen.length === 0) {
    // `resolveProjects` (projects/resolveProjects.ts): Vitest's own text.
    throw new VitestCommandError(`No projects matched the filter "${list.join('", "')}".`)
  }
  return chosen
}

/**
 * `provino vitest`: parse, read the config, run once, and end with Vitest's exit code.
 * @internal
 */
export async function runVitestCommand(
  args: readonly string[],
  io: VitestCommandIo,
): Promise<number> {
  setVitestEnv(process.env)
  const { stdout, stderr, cwd } = io
  const env = io.env ?? process.env
  try {
    // `vitest run` is the one-shot command; a bare `vitest` runs once here too (D175).
    const parsed = vitestCli.parse(args)
    if (report(parsed.diagnostics, stderr)) return VITEST_ERROR_EXIT
    const { argv } = parsed
    const request = vitestCli.toRunRequest(argv)
    if (request.mode !== 'run' && request.mode !== 'list-files') {
      throw new VitestCommandError(`the ${request.mode} mode is not supported`)
    }
    const { options } = argv
    const read = await readVitestConfig({
      cwd,
      ...(typeof options.root === 'string' ? { root: options.root } : {}),
      ...(typeof options.mode === 'string' ? { mode: options.mode } : {}),
      ...(request.configPath === undefined ? {} : { config: request.configPath }),
      test: vitestArgvToTestConfig(argv),
    })
    if (report(read.diagnostics, stderr)) return VITEST_ERROR_EXIT
    const rootTest = read.root.test
    const silent = options.silent ?? rootTest.silent
    if (silent === 'passed-only') {
      throw new VitestCommandError('--silent=passed-only is not supported')
    }
    const includeTaskLocation = includeTaskLocationOf(
      options.includeTaskLocation,
      rootTest.includeTaskLocation,
    )
    if (request.fileFilters.some((filter) => filter.kind === 'pathLine') && !includeTaskLocation) {
      throw new VitestCommandError(LOCATION_DISABLED)
    }
    // `sequence.shuffle` and `sequence.seed`: one seed for the files and the tests (Vitest draws
    // `Date.now()` once when none is given), so a project with no seed of its own shares it.
    const { files: shuffleFiles, seed } = vitestSequenceOf(rootTest.sequence)
    const chosen = chooseProjects(read.projects, options.project)
    const neutrals = chosen.map((neutral) =>
      neutral.randomize === true && neutral.seed === undefined ? { ...neutral, seed } : neutral,
    )
    const ci = Boolean(env.CI)
    const projects: ResolvedProject[] = []
    for (const neutral of neutrals) {
      const { project, environments } = withVitestEnvironment(neutral)
      projects.push(
        await resolveNeutralProject(project, { dialect: vitestNodeDialect, environments, ci }),
      )
    }
    const [project, ...others] = projects
    if (project === undefined) throw new VitestCommandError('the config has no project to run')

    const maxWorkers = maxWorkersOf(rootTest.maxWorkers, rootTest.fileParallelism)
    const pool: ExecuteOptions['pool'] = {
      workerEnv: VITEST_WORKER_ENV,
      ...(rootTest.pool === 'threads' ? { kind: 'threads' as const } : {}),
      ...(maxWorkers === undefined ? {} : { maxWorkers }),
    }
    const shared: SharedOptions = {
      project,
      others,
      root: read.root.root,
      cwd,
      stdout,
      stderr,
      env,
      pool,
      testNamePattern: request.namePattern,
      fileFilters: request.fileFilters,
      ...(io.signal === undefined ? {} : { signal: io.signal }),
      ...(io.forceSignal === undefined ? {} : { forceSignal: io.forceSignal }),
    }
    if (request.mode === 'list-files') {
      return await listCommand({
        argv,
        request,
        shared,
        projects,
        projectNames: neutrals.map((neutral) => neutral.name),
        includeTaskLocation,
      })
    }

    const plan =
      io.reporters === undefined
        ? // What the file gave, not `test`: the defaults hold `['default']`, which is no choice.
          reporterPlan(options.reporter, read.root.given.reporters, env)
        : { text: io.reporters, json: false, vitest: [] }
    // Only a json run reads the results module (D115, `speed`).
    const results = plan.json
      ? (await import('@provino/dialect-vitest/results')).createVitestResults({
          roots: projects.map((each) => each.rootDir),
          passWithNoTests: request.passWithNoTests === true || rootTest.passWithNoTests === true,
          includeTaskLocation,
        })
      : undefined
    // Only a run that names one of Vitest's own reporters loads them (D115, `speed`).
    const vitestReporters =
      plan.vitest.length === 0
        ? undefined
        : await (await import('./vitest-reporters.ts')).setUpVitestReporters(plan.vitest, {
            // Each project's own `test` keys are not read back from the reader: its name and root
            // over the root's.
            projects: projects.map((each) => ({
              name: each.name,
              root: each.rootDir,
              config: { ...rootTest, root: each.rootDir, name: each.name },
            })),
            root: read.root.root,
            config: { ...rootTest, root: read.root.root },
            outputFile: options.outputFile ?? rootTest.outputFile,
            stdout,
            stderr,
            env,
          })
    const shard = shardOf(options.shard)
    const bail = typeof rootTest.bail === 'number' && rootTest.bail > 0 ? rootTest.bail : undefined
    const passWithNoTests = request.passWithNoTests ?? rootTest.passWithNoTests === true
    const result = await executeProject({
      ...shared,
      // Only `json` or Vitest's own reporters: no text at all, as Vitest prints only theirs.
      ...(plan.text === undefined
        ? {}
        : { reporters: plan.text.length === 0 && plan.json ? [] : plan.text }),
      ...(results === undefined && vitestReporters === undefined
        ? {}
        : {
            leadingReporters: [
              ...(results === undefined ? [] : [results.reporter]),
              ...(vitestReporters ?? []),
            ],
          }),
      // Vitest's own github-actions annotates the run: Provino's would say it again.
      ...(plan.vitest.some((entry) => entry.kind === 'github-actions')
        ? { env: { ...env, GITHUB_ACTIONS: undefined } }
        : {}),
      display: {
        ...(silent === true ? { silent: true } : {}),
        ...(request.colour === undefined ? {} : { colour: request.colour }),
      },
      update: request.update,
      // `sequence.shuffle.files`: Vitest's RandomSequencer, in place of its size and history sort,
      // unless the config names a sequencer of its own (`resolveConfig.ts` L834-L841 only defaults it).
      ...(shuffleFiles && !namesSequencer(rootTest.sequence)
        ? { fileOrder: vitestFileOrder(seed) }
        : {}),
      passWithNoTests,
      ...(bail === undefined ? {} : { bail: { count: bail } }),
      ...(rootTest.logHeapUsage === true ? { logHeapUsage: true } : {}),
      ...(shard === undefined ? {} : { shard }),
      // Under `test.projects` the root project runs its own global setup and its values reach
      // every project under the project's own.
      ...(read.rootLayer === undefined ? {} : { globalSetup: read.rootLayer }),
    })
    if (result.summary !== null) {
      await afterRun(result.summary.files.length === 0, {
        passWithNoTests,
        json:
          results === undefined
            ? undefined
            : {
                text: JSON.stringify(results.json()),
                outputFile: plan.jsonOutputFile,
                runOutputFile: options.outputFile ?? rootTest.outputFile,
              },
        root: read.root.root,
        stdout,
        stderr,
      })
    }
    return result.exitCode
  } catch (error) {
    if (error instanceof VitestCliError) {
      stderr.write(`${error.upstreamName}: ${error.message}\n`)
      return VITEST_ERROR_EXIT
    }
    if (error instanceof VitestCommandError || error instanceof VitestConfigError) {
      stderr.write(`Error: ${error.message}\n`)
      return VITEST_ERROR_EXIT
    }
    if (error instanceof OrchestratorError && error.code === 'ORCH_LOCATION_FILE_NOT_FOUND') {
      stderr.write(`Error: ${locationNotFound(error.file ?? '')}\n`)
      return VITEST_ERROR_EXIT
    }
    if (isReporterLoadError(error)) {
      // Vitest prints the start error and its cause (cli-api.ts L170-L194), exit 1.
      stderr.write(`Error: ${error.message}\n${causeText(error.cause)}`)
      return VITEST_ERROR_EXIT
    }
    const message = usageMessage(error)
    if (message === undefined) throw error
    stderr.write(`${message}\n`)
    return VITEST_ERROR_EXIT
  }
}

/** What both commands hand `executeProject`: the projects, the filters and where output goes. */
type SharedOptions = Pick<
  ExecuteOptions,
  | 'project'
  | 'others'
  | 'root'
  | 'cwd'
  | 'stdout'
  | 'stderr'
  | 'env'
  | 'pool'
  | 'testNamePattern'
  | 'fileFilters'
  | 'signal'
  | 'forceSignal'
>

interface ListInput {
  readonly argv: VitestArgv
  readonly request: RunRequest
  readonly shared: SharedOptions
  readonly projects: readonly ResolvedProject[]
  readonly projectNames: readonly string[]
  readonly includeTaskLocation: boolean
}

/** The text of `--json`: `JSON.stringify(value, null, 2)` (cli-api.ts L295, L301). */
const jsonText = (value: unknown): string => JSON.stringify(value, null, 2)

/** `--json` and the text go to the file `--json=<file>` names (L295-L305), else to stdout. */
async function printList(input: ListInput, text: string): Promise<void> {
  const { json } = input.argv.options
  if (typeof json === 'string') {
    const { vitestReportFile } = await import('@provino/dialect-vitest/results')
    // Vitest's `list` says nothing about the file it wrote (cli-api.ts L295-L305).
    await vitestReportFile({
      root: rootOf(input),
      name: 'json',
      extension: 'json',
      own: json,
      outputFile: undefined,
      log: () => {},
    }).write(text)
  } else await input.shared.stdout.write(`${text}\n`)
}

const rootOf = ({ argv, shared }: ListInput): string =>
  typeof argv.options.root === 'string' ? argv.options.root : shared.cwd

/**
 * `vitest list` (cac.ts L346-L394, cli-api.ts L252-L333): the tests a collect-only run finds, one
 * line each (or JSON, to stdout or to the file `--json=<file>` names), or with `--filesOnly` the test
 * files. Exit 0 for an empty list; a run that fails (a file that fails to collect, a worker that
 * crashes) lists nothing and returns its exit code, as Vitest's `processCollected` does.
 * Divergence (D115, `speed`): a file is imported and its setup files run, where Vitest's `list`
 * parses it statically: a test whose name or existence depends on running code differs.
 */
async function listCommand(input: ListInput): Promise<number> {
  const { argv, shared, projects } = input
  const { stdout, stderr } = shared
  const { createVitestList, fileLines } = await import('@provino/dialect-vitest/results')
  if (argv.options.filesOnly === true) {
    const found = await listFiles(input)
    if (argv.options.json !== undefined) await printList(input, jsonText(found))
    else if (found.length > 0) {
      await stdout.write(
        fileLines(found, rootOf(input))
          .map((line) => `${line}\n`)
          .join(''),
      )
    }
    return 0
  }
  const collector = createVitestList({
    roots: projects.map((each) => each.rootDir),
    projectNames: input.projectNames,
    includeTaskLocation: input.includeTaskLocation,
  })
  const result = await executeProject({
    ...shared,
    reporters: [],
    leadingReporters: [collector.reporter],
    collectOnly: true,
    // An empty list is a list: exit 0 (`collect` returns no modules when no file matched).
    passWithNoTests: true,
  })
  const errors = collector.errors()
  if (errors.length > 0) {
    // `processCollected`: a file that failed to collect prints its errors and nothing is listed.
    for (const { file, error } of errors) stderr.write(`Error: ${file}: ${error.message}\n`)
    return VITEST_ERROR_EXIT
  }
  if (result.exitCode !== 0) return result.exitCode
  if (argv.options.json !== undefined) await printList(input, jsonText(collector.tests()))
  else {
    const lines = collector.lines()
    if (lines.length > 0) await stdout.write(lines.map((line) => `${line}\n`).join(''))
  }
  return 0
}

/**
 * `--filesOnly` (`getRelevantTestSpecifications`): the files the filters keep, project by project,
 * none run; a `file:line` filter whose file none of them is, is refused.
 */
async function listFiles(input: ListInput): Promise<VitestListedFile[]> {
  const { request, shared, projects } = input
  const perProject = await Promise.all(
    projects.map(async (each, index) => {
      const name = input.projectNames[index] ?? ''
      const files = selectFiles(await discoverProject(each), request.fileFilters, {
        rootDir: each.rootDir,
        cwd: shared.cwd,
      })
      return files.map((file) => ({
        file: file.path,
        ...(name === '' ? {} : { projectName: name }),
      }))
    }),
  )
  const found = perProject.flat()
  resolveLocations(
    found.map(({ file }) => file),
    request.fileFilters,
    shared.cwd,
  )
  return found
}

/** A reporter module that failed to load (`VITEST_REPORTER_LOAD`), without loading the results entry. */
function isReporterLoadError(error: unknown): error is Error {
  return (
    error instanceof Error && (error as { readonly code?: unknown }).code === 'VITEST_REPORTER_LOAD'
  )
}

/** `Caused by: <name>: <message>` for each cause down the chain. */
function causeText(cause: unknown): string {
  if (cause === undefined) return ''
  if (!(cause instanceof Error)) return `Caused by: ${String(cause)}\n`
  return `Caused by: ${cause.name}: ${cause.message}\n${causeText(cause.cause)}`
}

/** What a run prints after its reporters: Vitest's no-files line, then the json report. */
async function afterRun(
  noFiles: boolean,
  then: {
    readonly passWithNoTests: boolean
    readonly json:
      | {
          readonly text: string
          readonly outputFile: string | undefined
          readonly runOutputFile: unknown
        }
      | undefined
    readonly root: string
    readonly stdout: TextSink
    readonly stderr: NodeJS.WritableStream
  },
): Promise<void> {
  if (noFiles) {
    // `Logger.printNoTestFound` (logger.ts L167-L184): stdout under `passWithNoTests`, else stderr.
    if (then.passWithNoTests)
      await then.stdout.write('No test files found, exiting with code 0\n\n')
    else then.stderr.write('No test files found, exiting with code 1\n\n')
  }
  if (then.json !== undefined) {
    const { vitestReportFile } = await import('@provino/dialect-vitest/results')
    await vitestReportFile({
      root: then.root,
      name: 'json',
      extension: 'json',
      own: then.json.outputFile,
      outputFile: then.json.runOutputFile,
      log: async (text) => {
        await then.stdout.write(`${text}\n`)
      },
    }).write(then.json.text)
  }
}
