// `provino vitest <vitest arguments>` (T11.16, B25g): the Vitest command line, parsed by the Vitest
// dialect's own parser (a rebuild of cac's grammar), layered over the projects the Vitest config
// reader finds, run by the same coordinator as `provino run`, and ended with Vitest's exit codes.
// It runs once, as `vitest run` does: `watch` and `--watch` are refused (D175).

import { mkdir, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { dirname, resolve } from 'node:path'
import { type ResolvedProject, resolveNeutralProject } from '@provino/config'
import {
  readVitestConfig,
  VitestCliError,
  VitestConfigError,
  vitestArgvToTestConfig,
  vitestCli,
  vitestEnvironmentRef,
  vitestFileOrder,
  vitestNodeDialect,
} from '@provino/dialect-vitest/node'
import {
  discoverProject,
  missingLocationFile,
  OrchestratorError,
  type ShardSpec,
  selectFiles,
} from '@provino/orchestrator'
import type { TextSink } from '@provino/reporters'
import type { Diagnostic, EnvironmentRef, NeutralProject } from '@provino/types'
import type { ReporterChoice } from '../types.ts'
import { usageMessage } from './describe.ts'
import { type ExecuteOptions, executeProject } from './execute.ts'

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
  junit: 'not built yet',
  'github-actions': 'not built yet',
  tap: 'not supported under provino vitest',
  'tap-flat': 'not supported under provino vitest',
  'hanging-process': 'not supported under provino vitest',
  blob: 'not supported: --merge-reports is not built',
  html: 'not supported: @vitest/ui is not run',
  tree: 'not supported under provino vitest',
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
function reporterEntry(entry: unknown): { readonly name: string; readonly options: Rec } {
  if (typeof entry === 'string') return { name: entry, options: {} }
  if (Array.isArray(entry) && typeof entry[0] === 'string') {
    const options: unknown = entry[1]
    return {
      name: entry[0],
      options: typeof options === 'object' && options !== null ? (options as Rec) : {},
    }
  }
  throw new VitestCommandError('a reporter object or class is not supported under provino vitest')
}

type Rec = Readonly<Record<string, unknown>>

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
}

/** `--reporter` over `test.reporters` (the command line replaces the config's list, as in Vitest). */
function reporterPlan(cli: unknown, config: unknown): ReporterPlan {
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
  if (list.length === 0) return { text: undefined, json: false }
  const text: ReporterChoice[] = []
  let implicit = false
  let json = false
  let jsonOutputFile: string | undefined
  for (const entry of list) {
    const { name, options } = reporterEntry(entry)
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
    throw new VitestCommandError(
      refused === undefined
        ? `the reporter "${name}" is not supported under provino vitest (a custom reporter module is not hosted yet)`
        : `the reporter "${name}" is ${refused}`,
    )
  }
  return {
    text: implicit && text.length === 0 ? undefined : text,
    json,
    ...(jsonOutputFile === undefined ? {} : { jsonOutputFile }),
  }
}

/** `outputFile`: a path for every reporter, or one per reporter name (`getOutputFile`). */
function outputFileFor(outputFile: unknown, reporter: string): string | undefined {
  if (typeof outputFile === 'string') return outputFile
  if (typeof outputFile === 'object' && outputFile !== null) {
    const own = (outputFile as Record<string, unknown>)[reporter]
    return typeof own === 'string' ? own : undefined
  }
  return undefined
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

const isRec = (value: unknown): value is Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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
 * A project's name as Vitest shows it (`project.name`): what a config of `projects` names or
 * defaults each to (the package's name, else the directory's), and for the one root project only
 * the `name` it gives, else empty.
 */
function shownProjectNames(neutrals: readonly NeutralProject[], rootTest: Rec): readonly string[] {
  if (Array.isArray(rootTest.projects) && rootTest.projects.length > 0) {
    return neutrals.map((neutral) => neutral.name)
  }
  const { name } = rootTest
  const declared = typeof name === 'string' ? name : isRec(name) ? name.label : undefined
  return neutrals.map(() => (typeof declared === 'string' ? declared : ''))
}

/** `sequence.shuffle` as `resolveConfig` reads it (resolveConfig.ts L834-L845): which of files and tests shuffle. */
function shuffleOf(sequence: unknown): {
  readonly files: boolean
  readonly seed: number | undefined
} {
  const given = isRec(sequence) ? sequence : {}
  const { shuffle } = given
  return {
    files: shuffle === true || (isRec(shuffle) && shuffle.files === true),
    seed: typeof given.seed === 'number' ? given.seed : undefined,
  }
}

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
    const shuffle = shuffleOf(rootTest.sequence)
    const seed = shuffle.seed ?? Date.now()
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
    if (request.mode === 'list-files') {
      return await listCommand({
        argv,
        request,
        read,
        rootTest,
        projects,
        projectNames: shownProjectNames(neutrals, rootTest),
        includeTaskLocation,
        pool,
        env,
        io,
      })
    }

    const plan =
      io.reporters === undefined
        ? reporterPlan(options.reporter, rootTest.reporters)
        : { text: io.reporters, json: false }
    // Only a json run reads the results module (D115, `speed`).
    const results = plan.json
      ? (await import('@provino/dialect-vitest/results')).createVitestResults({
          roots: projects.map((each) => each.rootDir),
          passWithNoTests: request.passWithNoTests === true || rootTest.passWithNoTests === true,
          includeTaskLocation,
        })
      : undefined
    const shard = shardOf(options.shard)
    const bail = typeof rootTest.bail === 'number' && rootTest.bail > 0 ? rootTest.bail : undefined
    const passWithNoTests = request.passWithNoTests ?? rootTest.passWithNoTests === true
    const result = await executeProject({
      project,
      others,
      root: read.root.root,
      cwd,
      stdout,
      stderr,
      // Only `json`: no text at all, as Vitest prints only the report's line.
      ...(plan.text === undefined
        ? {}
        : { reporters: plan.text.length === 0 && plan.json ? [] : plan.text }),
      ...(results === undefined ? {} : { leadingReporters: [results.reporter] }),
      env,
      display: {
        ...(silent === true ? { silent: true } : {}),
        ...(request.colour === undefined ? {} : { colour: request.colour }),
      },
      pool,
      testNamePattern: request.namePattern,
      update: request.update,
      fileFilters: request.fileFilters,
      // `sequence.shuffle.files`: Vitest's RandomSequencer, in place of its size and history sort.
      ...(shuffle.files ? { fileOrder: vitestFileOrder(seed) } : {}),
      passWithNoTests,
      ...(bail === undefined ? {} : { bail: { count: bail } }),
      ...(rootTest.logHeapUsage === true ? { logHeapUsage: true } : {}),
      ...(shard === undefined ? {} : { shard }),
      ...(io.signal === undefined ? {} : { signal: io.signal }),
      ...(io.forceSignal === undefined ? {} : { forceSignal: io.forceSignal }),
    })
    if (result.summary !== null) {
      await afterRun(result.summary.files.length === 0, {
        passWithNoTests,
        json:
          results === undefined
            ? undefined
            : {
                text: JSON.stringify(results.json()),
                outputFile:
                  plan.jsonOutputFile ??
                  outputFileFor(options.outputFile ?? rootTest.outputFile, 'json'),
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
    const message = usageMessage(error)
    if (message === undefined) throw error
    stderr.write(`${message}\n`)
    return VITEST_ERROR_EXIT
  }
}

interface ListInput {
  readonly argv: ReturnType<typeof vitestCli.parse>['argv']
  readonly request: ReturnType<typeof vitestCli.toRunRequest>
  readonly read: Awaited<ReturnType<typeof readVitestConfig>>
  readonly rootTest: Rec
  readonly projects: readonly ResolvedProject[]
  readonly projectNames: readonly string[]
  readonly includeTaskLocation: boolean
  readonly pool: ExecuteOptions['pool']
  readonly env: NonNullable<VitestCommandIo['env']>
  readonly io: VitestCommandIo
}

/**
 * `vitest list` (cac.ts L346-L394, cli-api.ts L252-L333): the tests a collect-only run finds, one
 * line each (or JSON, to stdout or to the file `--json=<file>` names), or with `--filesOnly` the test
 * files. Exit 0 for an empty list; a file that fails to collect lists nothing and exits 1.
 * Nothing runs a test body or a hook (D115, `speed`: a file is imported, Vitest's `list` parses it
 * without running it: a difference for a test whose name or existence depends on running code).
 */
async function listCommand(input: ListInput): Promise<number> {
  const { argv, request, read, projects, io } = input
  const { options } = argv
  const { stdout, stderr, cwd } = io
  const [project, ...others] = projects
  if (project === undefined) throw new VitestCommandError('the config has no project to run')
  const root = typeof options.root === 'string' ? options.root : cwd
  const json = options.json !== undefined
  /** What `--json` and the text go to: `--json=<file>` writes the file (L295-L305), else stdout. */
  const print = async (text: string): Promise<void> => {
    if (typeof options.json === 'string') {
      const path = resolve(root, options.json)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, text)
    } else await stdout.write(`${text}\n`)
  }
  const { createVitestList, fileLines, listJson } = await import('@provino/dialect-vitest/results')
  if (options.filesOnly === true) {
    // `getRelevantTestSpecifications`: the files the filters keep, project by project, none run.
    const found: { readonly file: string; readonly projectName?: string }[] = []
    const every = new Set<string>()
    for (const [index, each] of projects.entries()) {
      const name = input.projectNames[index] ?? ''
      for (const file of selectFiles(await discoverProject(each), request.fileFilters, {
        rootDir: each.rootDir,
        cwd,
      })) {
        every.add(file.path)
        found.push({ file: file.path, ...(name === '' ? {} : { projectName: name }) })
      }
    }
    const missing = missingLocationFile(every, request.fileFilters, cwd)
    if (missing !== undefined) throw new VitestCommandError(locationNotFound(missing))
    if (json) await printJson(print, listJson, found)
    else if (found.length > 0)
      await stdout.write(
        fileLines(found, root)
          .map((l) => `${l}\n`)
          .join(''),
      )
    return 0
  }
  const collector = createVitestList({
    roots: projects.map((each) => each.rootDir),
    projectNames: input.projectNames,
    includeTaskLocation: input.includeTaskLocation,
  })
  const result = await executeProject({
    project,
    others,
    root: read.root.root,
    cwd,
    stdout,
    stderr,
    reporters: [],
    leadingReporters: [collector.reporter],
    env: input.env,
    pool: input.pool,
    collectOnly: true,
    testNamePattern: request.namePattern,
    fileFilters: request.fileFilters,
    // An empty list is a list: exit 0 (`collect` returns no modules when no file matched).
    passWithNoTests: true,
    ...(io.signal === undefined ? {} : { signal: io.signal }),
    ...(io.forceSignal === undefined ? {} : { forceSignal: io.forceSignal }),
  })
  const errors = collector.errors()
  if (errors.length > 0) {
    // `processCollected`: a file that failed to collect prints its errors and nothing is listed.
    for (const { file, error } of errors) stderr.write(`Error: ${file}: ${error.message}\n`)
    return VITEST_ERROR_EXIT
  }
  if (json) await printJson(print, listJson, collector.tests())
  else {
    const lines = collector.lines()
    if (lines.length > 0) await stdout.write(lines.map((line) => `${line}\n`).join(''))
  }
  return result.exitCode
}

async function printJson(
  print: (text: string) => Promise<void>,
  format: (value: unknown) => string,
  value: unknown,
): Promise<void> {
  await print(format(value))
}

/** What a run prints after its reporters: Vitest's no-files line, then the json report. */
async function afterRun(
  noFiles: boolean,
  then: {
    readonly passWithNoTests: boolean
    readonly json: { readonly text: string; readonly outputFile: string | undefined } | undefined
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
    await writeJsonReport(then.json.text, then.json.outputFile, then.root, then.stdout)
  }
}

/**
 * `JsonReporter.writeReport` (reporters/json.ts L227-L246): to `outputFile` (from the root), else to
 * `<root>/.vitest/json/output.json` (`createReport('json')`), and Vitest's line on stdout.
 */
async function writeJsonReport(
  text: string,
  outputFile: string | undefined,
  root: string,
  stdout: TextSink,
): Promise<void> {
  const reportFile =
    outputFile === undefined
      ? resolve(root, '.vitest', 'json', 'output.json')
      : resolve(root, outputFile)
  await mkdir(dirname(reportFile), { recursive: true })
  await writeFile(reportFile, text, 'utf-8')
  await stdout.write(`JSON report written to ${reportFile}\n`)
}
