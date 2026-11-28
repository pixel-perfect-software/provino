// Vitest 5.0.5's `github-actions` reporter (packages/vitest/src/node/reporters/github-actions.ts,
// `GithubActionsReporter`), built from the run's events: an `::error` workflow command for each
// error of a failed task and each unhandled error, a `::notice` (or the annotation's own type) for
// each `annotate` with a location, and the job summary appended to `GITHUB_STEP_SUMMARY`.
// Vitest 5.0.5's default `reporters` add it under `GITHUB_ACTIONS=true` (defaults.ts L108-L111), which
// `provino vitest` does when neither the command line nor the config names reporters.
import { writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { Reporter, SerializedError } from '@provino/types'
import { printVitestError, type VitestErrorOrigin } from './print-error.ts'
import {
  namesOf,
  type RunState,
  rootOf,
  runStateFor,
  unhandledOrigin,
  type VitestRunFold,
} from './run-state.ts'

/**
 * `JobSummaryOptions['fileLinks']` (github-actions.ts L50-L74).
 * @public
 */
export interface VitestJobSummaryFileLinks {
  readonly repository?: string | undefined
  readonly commitHash?: string | undefined
  readonly workspacePath?: string | undefined
}

/**
 * `GithubActionsReporterOptions` (github-actions.ts L15-L27).
 * @public
 */
export interface VitestGitHubActionsOptions {
  readonly onWritePath?: (path: string) => string
  readonly displayAnnotations?: boolean
  readonly jobSummary?: {
    readonly title?: string
    readonly enabled?: boolean
    readonly outputPath?: string | undefined
    readonly fileLinks?: VitestJobSummaryFileLinks
  }
}

/**
 * What the reporter needs of the run.
 * @public
 */
export interface VitestGitHubActionsRun {
  /** Each project's root, by the project's place among the run's projects. */
  readonly roots: readonly string[]
  /** The root project's root (`ctx.config.root`): an unhandled error is printed from it. */
  readonly root: string
  /** A fold of the run registered before this reporter; without it the reporter folds its own. */
  readonly fold?: VitestRunFold
  /** The root project's `name` (`config.name`), which the summary's title carries. */
  readonly name?: string
  /** Where Vitest's `logger.log` writes: stdout. */
  readonly log: (text: string) => void | Promise<void>
  /** Where `logger.warn` writes: stderr. */
  readonly warn: (text: string) => void
  /** Where the defaults come from (`GITHUB_STEP_SUMMARY`, `GITHUB_REPOSITORY`, ...). */
  readonly env: Readonly<Record<string, string | undefined>>
}

const DEFAULT_TITLE = 'Vitest Test Report'

/**
 * Vitest's github-actions reporter as a neutral reporter.
 * @public
 */
export function createVitestGitHubActions(
  run: VitestGitHubActionsRun,
  options: VitestGitHubActionsOptions = {},
): Reporter {
  const { state, fold } = runStateFor(run.fold, run.roots)
  const onWritePath = options.onWritePath ?? ((path: string) => path)
  const displayAnnotations = options.displayAnnotations ?? true
  // `deepMerge(defaultOptions, options)`: the defaults read the environment.
  const summary = {
    enabled: options.jobSummary?.enabled ?? true,
    title: options.jobSummary?.title,
    outputPath:
      options.jobSummary !== undefined && 'outputPath' in options.jobSummary
        ? options.jobSummary.outputPath
        : run.env.GITHUB_STEP_SUMMARY,
    fileLinks: {
      repository: options.jobSummary?.fileLinks?.repository ?? run.env.GITHUB_REPOSITORY,
      commitHash: options.jobSummary?.fileLinks?.commitHash ?? run.env.GITHUB_SHA,
      workspacePath: options.jobSummary?.fileLinks?.workspacePath ?? run.env.GITHUB_WORKSPACE,
    },
  }
  return {
    ...fold,
    name: 'vitest-github-actions',
    // `onTestCaseAnnotate` (L114-L132).
    annotation: async (test, event) => {
      fold.annotation?.(test, event)
      if (event.location === null || !displayAnnotations) return
      const builtIn = BUILT_IN_TYPES.includes(event.kind)
      const formatted = formatMessage({
        command: builtIn ? event.kind : 'notice',
        properties: {
          file: event.location.file,
          line: String(event.location.line),
          column: String(event.location.column),
          ...(builtIn ? {} : { title: event.kind }),
        },
        message: stripVTControlCharacters(event.message),
      })
      await run.log(`\n${formatted}`)
    },
    'run:end': async (end) => {
      fold['run:end']?.(end)
      await annotateErrors(state, run, onWritePath)
      if (summary.enabled && summary.outputPath) {
        const text = renderSummary(
          collectSummaryData(state, run.name),
          summary.title,
          summary.fileLinks,
        )
        try {
          writeFileSync(summary.outputPath, text, { flag: 'a' })
        } catch (error) {
          run.warn(`Could not write summary to \`options.summary.outputPath\` ${String(error)}\n`)
        }
      }
    },
  }
}

const BUILT_IN_TYPES: readonly string[] = ['notice', 'error', 'warning']

/** `onTestRunEnd`'s annotations (L134-L196), written in one write. */
async function annotateErrors(
  state: RunState,
  run: VitestGitHubActionsRun,
  onWritePath: (path: string) => string,
): Promise<void> {
  const entries: {
    readonly title: string
    readonly error: SerializedError
    readonly root: string
    readonly origin: VitestErrorOrigin
  }[] = []
  for (const entry of state.unhandled) {
    const origin = unhandledOrigin(state, entry)
    entries.push({ title: 'Unhandled error', error: entry.error, root: run.root, origin })
  }
  for (const file of state.files.values()) {
    const root = rootOf(state, file.info)
    const project = file.info.project
    // `getTasks(file)`: the file, then every suite and test below it, named from the file down.
    for (const id of file.order) {
      const node = file.nodes.get(id)
      if (node === undefined) continue
      const own = node.type === 'file' ? file.result : file.results.get(id)
      if (own?.state !== 'fail') continue
      const title = [file.info.path, ...namesOf(file, id)].join(' > ')
      for (const error of own.errors) {
        entries.push({ title: project ? `[${project}] ${title}` : title, error, root, origin: {} })
      }
    }
  }
  const lines: string[] = []
  for (const { title, error, root, origin } of entries) {
    const result = printVitestError(error, root, origin)
    const stack = result.nearest
    if (stack === undefined) continue
    const formatted = formatMessage({
      command: 'error',
      properties: {
        file: onWritePath(stack.file),
        title,
        line: String(stack.line),
        column: String(stack.column),
      },
      message: stripVTControlCharacters(result.output),
    })
    lines.push(`\n${formatted}`)
  }
  // One `logger.log` a line upstream; the same text in one write.
  if (lines.length > 0) await run.log(lines.join('\n'))
}

/**
 * `formatMessage` (L227-L245): a workflow command, its properties and data escaped.
 * @internal
 */
export function formatMessage({
  command,
  properties,
  message,
}: {
  readonly command: string
  readonly properties: Readonly<Record<string, string>>
  readonly message: string
}): string {
  let result = `::${command}`
  Object.entries(properties).forEach(([k, v], i) => {
    result += i === 0 ? ' ' : ','
    result += `${k}=${escapeProperty(v)}`
  })
  result += `::${escapeData(message)}`
  return result
}

function escapeData(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

function escapeProperty(s: string): string {
  return s
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
    .replace(/:/g, '%3A')
    .replace(/,/g, '%2C')
}

interface SummaryData {
  readonly name: string | null
  readonly fileStats: { failed: number; passed: number }
  readonly testsStats: {
    failed: number
    passed: number
    expectedFail: number
    skipped: number
    todo: number
  }
  readonly flakyTests: {
    readonly path: { readonly relative: string; readonly absolute: string }
    readonly tests: {
      readonly testName: string
      readonly line: number | undefined
      readonly retries: { readonly allowed: number; readonly count: number; readonly ratio: number }
    }[]
  }[]
}

/** `collectSummaryData` (L276-L366). */
function collectSummaryData(state: RunState, name: string | undefined): SummaryData {
  const data: SummaryData = {
    name: name || null,
    fileStats: { failed: 0, passed: 0 },
    testsStats: { failed: 0, passed: 0, expectedFail: 0, skipped: 0, todo: 0 },
    flakyTests: [],
  }
  for (const file of state.files.values()) {
    if (file.result === undefined) continue
    const flaky: SummaryData['flakyTests'][number] = {
      path: {
        relative: file.info.path,
        absolute: join(rootOf(state, file.info), file.info.path),
      },
      tests: [],
    }
    if (file.result.state === 'fail') data.fileStats.failed += 1
    if (file.result.state === 'pass') data.fileStats.passed += 1
    for (const id of file.order) {
      const node = file.nodes.get(id)
      if (node?.type !== 'test') continue
      const result = file.results.get(id)
      if (node.mode === 'skip' || result?.state === 'skip') data.testsStats.skipped += 1
      else if (node.mode === 'todo' || result?.state === 'todo') data.testsStats.todo += 1
      else if (result?.state === 'fail') data.testsStats.failed += 1
      else if (result?.state === 'pass') {
        if (node.expectFail) data.testsStats.expectedFail += 1
        else data.testsStats.passed += 1
      }
      const retryCount = file.retries.get(id) ?? 0
      if (retryCount > 0 && result?.state === 'pass') {
        const allowed = node.retry
        flaky.tests.push({
          retries: { allowed, count: retryCount, ratio: retryCount / allowed },
          line: node.location?.line,
          testName: namesOf(file, id).join(' > '),
        })
      }
    }
    if (flaky.tests.length > 0) {
      flaky.tests.sort((a, b) => b.retries.ratio - a.retries.ratio)
      data.flakyTests.push(flaky)
    }
  }
  return data
}

const noun = (count: number, singular: string, plural: string): string =>
  count === 1 ? singular : plural

function createGitHubFileLinkCreator(
  fileLinks: VitestJobSummaryFileLinks,
): (path: string, line?: number) => string | null {
  const { repository, commitHash, workspacePath } = fileLinks
  if (repository !== undefined && commitHash !== undefined && workspacePath !== undefined) {
    return (path, line) => {
      const lineFragment = line !== undefined ? `#L${line}` : ''
      return `https://github.com/${repository}/blob/${commitHash}/${relative(workspacePath, path)}${lineFragment}`
    }
  }
  return () => null
}

function mdLink(text: string, url: string | null): string {
  return url === null ? text : `[${text}](${url})`
}

/** `renderStats` (L392-L451). */
function renderStats({ fileStats, testsStats }: SummaryData): string {
  const SEPARATOR_SYMBOL = ' · '
  const fileInfoTotal = fileStats.failed + fileStats.passed
  const primaryInfoTotal = testsStats.failed + testsStats.passed + testsStats.expectedFail
  const secondaryInfoTotal = testsStats.skipped + testsStats.todo
  const fileInfo: string[] = []
  const primaryInfo: string[] = []
  const secondaryInfo: string[] = []
  if (fileStats.failed > 0) {
    fileInfo.push(`❌ **${fileStats.failed} ${noun(fileStats.failed, 'failure', 'failures')}**`)
  }
  if (fileStats.passed > 0) {
    fileInfo.push(`✅ **${fileStats.passed} ${noun(fileStats.passed, 'pass', 'passes')}**`)
  }
  fileInfo.push(`${fileInfoTotal} total`)
  if (testsStats.failed > 0) {
    primaryInfo.push(
      `❌ **${testsStats.failed} ${noun(testsStats.failed, 'failure', 'failures')}**`,
    )
  }
  if (testsStats.passed > 0) {
    primaryInfo.push(`✅ **${testsStats.passed} ${noun(testsStats.passed, 'pass', 'passes')}**`)
  }
  if (testsStats.expectedFail > 0) {
    primaryInfo.push(
      `🔵 **${testsStats.expectedFail} expected ${noun(testsStats.expectedFail, 'failure', 'failures')}**`,
    )
  }
  primaryInfo.push(`${primaryInfoTotal} total`)
  if (testsStats.skipped > 0) {
    secondaryInfo.push(`${testsStats.skipped} ${noun(testsStats.skipped, 'skip', 'skips')}`)
  }
  if (testsStats.todo > 0) {
    secondaryInfo.push(`${testsStats.todo} ${noun(testsStats.todo, 'todo', 'todos')}`)
  }
  let output = `\n### Summary\n\n- **Test Files**: ${fileInfo.join(SEPARATOR_SYMBOL)}\n- **Test Results**: ${primaryInfo.join(SEPARATOR_SYMBOL)}\n`
  if (secondaryInfo.length > 0) {
    secondaryInfo.push(`${secondaryInfoTotal} total`)
    output += `- **Other**: ${secondaryInfo.join(SEPARATOR_SYMBOL)}\n`
  }
  return output
}

/** `renderSummary` (L453-L489). */
function renderSummary(
  data: SummaryData,
  title: string | undefined,
  fileLinks: VitestJobSummaryFileLinks,
): string {
  const fileLinkCreator = createGitHubFileLinkCreator(fileLinks)
  const header = title ?? (data.name ? `(${data.name}) ${DEFAULT_TITLE}` : DEFAULT_TITLE)
  let summary = `## ${header}\n${renderStats(data)}`
  if (data.flakyTests.length > 0) {
    summary +=
      '\n### Flaky Tests\n\nThese tests passed only after one or more retries, indicating potential instability.\n'
    for (const flakyTests of data.flakyTests) {
      summary += `\n##### \`${flakyTests.path.relative}\` (${flakyTests.tests.length} flaky tests)\n`
      for (const flakyTest of flakyTests.tests) {
        const retriesText = `passed on retry ${flakyTest.retries.count} out of ${flakyTest.retries.allowed}`
        summary += `\n- ${mdLink(`\`${flakyTest.testName}\``, fileLinkCreator(flakyTests.path.absolute, flakyTest.line))} (${flakyTest.retries.ratio >= 0.8 ? `**${retriesText}**` : retriesText})`
      }
      summary += '\n'
    }
  }
  if (!summary.endsWith('\n')) summary += '\n'
  return summary
}
