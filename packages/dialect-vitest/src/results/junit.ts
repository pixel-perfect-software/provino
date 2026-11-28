// Vitest 5.0.5's `junit` reporter (packages/vitest/src/node/reporters/junit.ts, `JUnitReporter`), built
// from the run's events (D103's pattern, as `json.ts`). The document, its attributes in Vitest's
// order, the escaping, the time format and every string option are the reporter's own; the
// failure text is `printVitestError`, Vitest's `logger.formatError`.
import { hostname as osHostname } from 'node:os'
import { basename, join, relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { Reporter, SerializedError, TaskNode, TaskResult } from '@provino/types'
import { printVitestError } from './print-error.ts'
import {
  childrenOf,
  createRunState,
  type FileState,
  isSkipped,
  type RunState,
  rootOf,
} from './run-state.ts'

/**
 * `ClassnameTemplateVariables` (junit.ts L16-L31).
 * @public
 */
export interface VitestJUnitClassnameVariables {
  readonly filename: string
  readonly filepath: string
  readonly basename: string
  readonly classname: string
  readonly title: string
  readonly suitename: string
  readonly displayName: string
}

/**
 * `SuiteNameTemplateVariables` (junit.ts L33-L49).
 * @public
 */
export interface VitestJUnitSuiteNameVariables {
  readonly filepath: string
  readonly filename: string
  readonly basename: string
  readonly displayName: string
  readonly title: string
}

/**
 * `JUnitOptions` (junit.ts L51-L130), less `outputFile` and `stdout`, which say where the
 * document goes: the caller writes it.
 * @public
 */
export interface VitestJUnitOptions {
  readonly classnameTemplate?: string | ((vars: VitestJUnitClassnameVariables) => string)
  readonly titleTemplate?: string | ((vars: VitestJUnitClassnameVariables) => string)
  readonly suiteNameTemplate?: string | ((vars: VitestJUnitSuiteNameVariables) => string)
  readonly ancestorSeparator?: string
  readonly suiteName?: string
  readonly includeConsoleOutput?: boolean
  readonly addFileAttribute?: boolean
  readonly hostname?: string
  readonly stackTrace?: boolean
}

/**
 * The collector: `reporter` goes on the bus, `xml()` gives the document once the run has ended.
 * @public
 */
export interface VitestJUnit {
  readonly reporter: Reporter
  xml(): string
}

/**
 * What the collector needs of the run.
 * @public
 */
export interface VitestJUnitRun {
  /** Each project's root, by the project's place among the run's projects. */
  readonly roots: readonly string[]
  /** The root the report's paths are under (`ctx.config.root`). */
  readonly root: string
  /** The wall clock for `timestamp`; default `() => new Date()`. */
  readonly now?: () => Date
}

// https://gist.github.com/john-doherty/b9195065884cdbfd2017a4756e6409cc (junit.ts L176-L203)
function removeInvalidXMLCharacters(value: unknown, removeDiscouragedChars: boolean): string {
  let regex =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Vitest's own pattern.
    /([\0-\x08\v\f\x0E-\x1F\uFFFD\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF])/g
  let text = String(value || '').replace(regex, '')
  if (removeDiscouragedChars) {
    regex = new RegExp(
      '([\\x7F-\\x84]|[\\x86-\\x9F]|[\\uFDD0-\\uFDEF]|\\uD83F[\\uDFFE\\uDFFF]|(?:\\uD87F[\\uDF' +
        'FE\\uDFFF])|\\uD8BF[\\uDFFE\\uDFFF]|\\uD8FF[\\uDFFE\\uDFFF]|(?:\\uD93F[\\uDFFE\\uD' +
        'FFF])|\\uD97F[\\uDFFE\\uDFFF]|\\uD9BF[\\uDFFE\\uDFFF]|\\uD9FF[\\uDFFE\\uDFFF]' +
        '|\\uDA3F[\\uDFFE\\uDFFF]|\\uDA7F[\\uDFFE\\uDFFF]|\\uDABF[\\uDFFE\\uDFFF]|(?:\\' +
        'uDAFF[\\uDFFE\\uDFFF])|\\uDB3F[\\uDFFE\\uDFFF]|\\uDB7F[\\uDFFE\\uDFFF]|(?:\\uDBBF' +
        '[\\uDFFE\\uDFFF])|\\uDBFF[\\uDFFE\\uDFFF](?:[\\0-\\t\\v\\f\\x0E-\\u2027\\u202A-\\uD7FF\\' +
        'uE000-\\uFFFF]|[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|' +
        '(?:[^\\uD800-\\uDBFF]|^)[\\uDC00-\\uDFFF]))',
      'g',
    )
    text = text.replace(regex, '')
  }
  return text
}

/**
 * `escapeXML` (junit.ts L205-L215).
 * @public
 */
export function escapeXML(value: unknown): string {
  return removeInvalidXMLCharacters(
    stripVTControlCharacters(String(value))
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;'),
    true,
  )
}

/**
 * `executionTime` (junit.ts L217-L222): seconds, up to ten fraction digits, no grouping.
 * @public
 */
export function executionTime(durationMS: number): string {
  return (durationMS / 1000).toLocaleString('en-US', {
    useGrouping: false,
    maximumFractionDigits: 10,
  })
}

/** A testcase of the report: a test, or a suite whose hooks failed (`TaskWithMeta`). */
interface Case {
  readonly node: TaskNode
  readonly result: TaskResult | undefined
  /** The name as written: the test's full title, or the suite's own name. */
  readonly name: string
  readonly leafName?: string
  readonly classname?: string
  readonly suitename?: string
  readonly errors: readonly SerializedError[]
  readonly failed: boolean
  readonly durationMs: number
}

/** Vitest's `IndentedLogger`: four spaces a level for elements, raw text for bodies. */
class Writer {
  readonly lines: string[] = []
  #depth = 0
  log(text: string): void {
    this.lines.push(`${'    '.repeat(this.#depth)}${text}`)
  }
  raw(text: string): void {
    this.lines.push(text)
  }
  element(name: string, attrs: Readonly<Record<string, unknown>>, children: () => void): void {
    const pairs: string[] = []
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined) continue
      pairs.push(`${key}="${escapeXML(value)}"`)
    }
    this.log(`<${name}${pairs.length > 0 ? ` ${pairs.join(' ')}` : ''}>`)
    this.#depth++
    children()
    this.#depth--
    this.log(`</${name}>`)
  }
}

/** `applyTemplate` (junit.ts L318-L333): each `{key}` replaced, or the function called. */
function applyTemplate<V extends object>(
  template: string | ((vars: V) => string),
  vars: V,
): string {
  if (typeof template === 'function') return template(vars)
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${key}\\}`, 'g'), () => String(value))
  }
  return out
}

/**
 * Folds a run's events into Vitest's JUnit document.
 * @public
 */
export function createVitestJUnit(
  run: VitestJUnitRun,
  options: VitestJUnitOptions = {},
): VitestJUnit {
  const { state, reporter } = createRunState(run.roots)
  const now = run.now ?? (() => new Date())
  return {
    reporter: { ...reporter, name: 'vitest-junit' },
    xml: () => junitXml(state, run.root, options, now),
  }
}

/** `flattenTasks` (junit.ts L150-L174) over the file's top-level tasks. */
function flatten(file: FileState, separator: string): Case[] {
  const cases: Case[] = []
  const walk = (node: TaskNode, base: string, suiteName: string): void => {
    const result = file.results.get(node.id)
    if (node.type === 'test') {
      cases.push({
        node,
        result,
        name: base ? `${base}${separator}${node.name}` : node.name,
        leafName: node.name,
        classname: base,
        suitename: suiteName,
        errors: result?.errors ?? [],
        failed: result?.state === 'fail',
        durationMs: result?.durationMs ?? 0,
      })
      return
    }
    const nextBase = base ? `${base}${separator}${node.name}` : node.name
    for (const child of childrenOf(file, node.id)) walk(child, nextBase, suiteName || node.name)
  }
  for (const child of childrenOf(file, file.info.fileId)) walk(child, '', '')
  return cases
}

function suiteCase(
  node: TaskNode,
  result: TaskResult | undefined,
  name: string,
  errors: readonly SerializedError[],
  durationMs: number | undefined,
): Case {
  return { node, result, name, errors, failed: true, durationMs: durationMs ?? 0 }
}

/** `onTestRunEnd` (junit.ts L516-L652). */
function junitXml(
  state: RunState,
  root: string,
  options: VitestJUnitOptions,
  now: () => Date,
): string {
  const separator = options.ancestorSeparator ?? ' > '
  const includeConsoleOutput = options.includeConsoleOutput ?? true
  const stackTrace = options.stackTrace ?? true
  const host = options.hostname || osHostname()
  const out = new Writer()
  out.log('<?xml version="1.0" encoding="UTF-8" ?>')

  const files = [...state.files.values()].filter((file) => file.result !== undefined)
  const transformed = files.map((file) => {
    const cases = flatten(file, separator)
    const stats = {
      failures: cases.filter((entry) => entry.failed).length,
      skipped: cases.filter((entry) => isSkipped(entry.node, entry.result)).length,
    }
    // Suites with errors (a failed `beforeAll`/`afterAll`), the file's own first: `getSuites(file)`
    // holds the file.
    const fileNode = file.nodes.get(file.info.fileId)
    const fileErrors = file.loadFailed ? [] : (file.result?.errors ?? [])
    if (fileNode !== undefined && fileErrors.length > 0) {
      cases.push(
        suiteCase(fileNode, undefined, file.info.path, fileErrors, file.result?.durationMs),
      )
      stats.failures++
    }
    for (const id of file.order) {
      const node = file.nodes.get(id)
      const result = file.results.get(id)
      if (node?.type !== 'suite' || result === undefined || result.errors.length === 0) continue
      cases.push(suiteCase(node, result, node.name, result.errors, result.durationMs))
      stats.failures++
    }
    // A file that failed to load and has no tests is one failed testcase (junit.ts L555-L580).
    if (cases.length === 0 && file.result?.state === 'fail') {
      stats.failures = 1
      const node: TaskNode = fileNode ?? {
        id: file.info.fileId,
        parentId: null,
        fileId: file.info.fileId,
        name: file.info.path,
        mode: 'run',
        location: null,
        tags: [],
        meta: {},
        type: 'file',
        path: file.info.path,
        projectName: file.info.project,
        children: [],
      }
      const errors = file.result.errors.length > 0 ? file.result.errors : file.collectErrors
      cases.push(suiteCase(node, undefined, file.info.path, errors, file.result.durationMs))
    }
    return { file, cases, stats }
  })

  const totals = {
    name: options.suiteName || 'vitest tests',
    tests: transformed.reduce((sum, entry) => sum + entry.cases.length, 0) + state.unhandled.length,
    failures: transformed.reduce((sum, entry) => sum + entry.stats.failures, 0),
    errors: state.unhandled.length,
    time: transformed.reduce((sum, entry) => sum + (entry.file.result?.durationMs ?? 0), 0),
  }

  const ordered = transformed
    .map((entry) => {
      const filepath = join(rootOf(state, entry.file.info), entry.file.info.path)
      const filename = relative(root, filepath)
      const suiteName = suiteNameOf(entry.file, filename, filepath, options)
      return { ...entry, filename, filepath, suiteName }
    })
    // A plain byte compare, as Vitest sorts (junit.ts L600-L608).
    .sort((a, b) => (a.suiteName < b.suiteName ? -1 : a.suiteName > b.suiteName ? 1 : 0))

  const run = { includeConsoleOutput, stackTrace, root }
  out.element('testsuites', { ...totals, time: executionTime(totals.time) }, () => {
    for (const { file, cases, stats, filename, filepath, suiteName } of ordered) {
      out.element(
        'testsuite',
        {
          name: suiteName,
          timestamp: now().toISOString(),
          hostname: host,
          tests: cases.length,
          failures: stats.failures,
          errors: 0,
          skipped: stats.skipped,
          time: executionTime(file.result?.durationMs ?? 0),
        },
        () => {
          for (const entry of cases) writeCase(out, file, entry, filename, filepath, options, run)
        },
      )
    }
    if (state.unhandled.length > 0) {
      writeUnhandled(out, state.unhandled, host, now, stackTrace, root)
    }
  })
  return `${out.lines.join('\n')}\n`
}

/** `resolveSuiteNameTemplate` (junit.ts L428-L455). */
function suiteNameOf(
  file: FileState,
  filename: string,
  filepath: string,
  options: VitestJUnitOptions,
): string {
  if (!options.suiteNameTemplate) return filename
  const firstSuite = childrenOf(file, file.info.fileId).find((node) => node.type === 'suite')
  return applyTemplate(options.suiteNameTemplate, {
    filepath,
    filename,
    basename: basename(filepath),
    displayName: file.info.project,
    title: firstSuite?.name ?? basename(filepath),
  })
}

/** `writeTasks` (junit.ts L335-L426). */
function writeCase(
  out: Writer,
  file: FileState,
  entry: Case,
  filename: string,
  filepath: string,
  options: VitestJUnitOptions,
  run: {
    readonly includeConsoleOutput: boolean
    readonly stackTrace: boolean
    readonly root: string
  },
): void {
  const vars: VitestJUnitClassnameVariables = {
    filename,
    filepath,
    basename: basename(filepath),
    classname: entry.classname ?? '',
    title: entry.leafName ?? entry.name,
    suitename: entry.suitename ?? '',
    displayName: file.info.project,
  }
  const classname = options.classnameTemplate
    ? applyTemplate(options.classnameTemplate, vars)
    : filename
  const name = options.titleTemplate ? applyTemplate(options.titleTemplate, vars) : entry.name
  out.element(
    'testcase',
    {
      classname,
      file: options.addFileAttribute ? filename : undefined,
      name,
      time: executionTime(entry.durationMs),
    },
    () => {
      // `writeSystemOut`, then `writeLogs(task, 'err')`: both only with `includeConsoleOutput`.
      const logs = file.logs.get(entry.node.id) ?? []
      if (run.includeConsoleOutput) {
        for (const stream of ['stdout', 'stderr'] as const) {
          const own = logs.filter((log) => log.type === stream)
          if (own.length === 0) continue
          out.element(stream === 'stdout' ? 'system-out' : 'system-err', {}, () => {
            for (const log of own) out.raw(escapeXML(log.content))
          })
        }
      }
      if (entry.node.type === 'test' && isSkipped(entry.node, entry.result)) out.log('<skipped/>')
      if (entry.failed) {
        for (const error of entry.errors)
          writeError(out, 'failure', error, run.stackTrace, run.root)
      }
    },
  )
}

/** `writeErrorElement` (junit.ts L457-L478). */
function writeError(
  out: Writer,
  element: 'failure' | 'error',
  error: SerializedError,
  stackTrace: boolean,
  root: string,
): void {
  out.element(element, { message: error.message, type: error.name }, () => {
    if (!stackTrace) return
    out.raw(escapeXML(printVitestError(error, root).output.trim()))
  })
}

/** `writeUnhandledErrorsTestsuite` (junit.ts L480-L514), without `VITEST_TEST_PATH`. */
function writeUnhandled(
  out: Writer,
  errors: readonly SerializedError[],
  host: string,
  now: () => Date,
  stackTrace: boolean,
  root: string,
): void {
  out.element(
    'testsuite',
    {
      name: 'vitest unhandled errors',
      timestamp: now().toISOString(),
      hostname: host,
      tests: errors.length,
      failures: 0,
      errors: errors.length,
      skipped: 0,
      time: '0',
    },
    () => {
      const key = (error: SerializedError): string => `\0\0${error.name}\0${error.message}`
      const sorted = [...errors].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
      for (const error of sorted) {
        const title = error.name || 'Unhandled Error'
        out.element(
          'testcase',
          {
            classname: 'vitest unhandled errors',
            name: error.message ? `${title}: ${error.message}` : title,
            time: '0',
          },
          () => writeError(out, 'error', error, stackTrace, root),
        )
      }
    },
  )
}
