// Vitest 5.0.5's `junit` reporter (packages/vitest/src/node/reporters/junit.ts, `JUnitReporter`), built
// from the run's events (D103's pattern, as `json.ts`). The document, its attributes in Vitest's
// order, the escaping, the time format and every string option are the reporter's own; the
// failure text is `printVitestError`, Vitest's `logger.formatError`. Where the document goes is
// the caller's (`write`, over `report-file.ts`).
import { hostname as osHostname } from 'node:os'
import { basename, join, relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { Reporter, SerializedError, TaskId, TaskNode, TaskResult } from '@provino/types'
import { printVitestError, type VitestErrorOrigin } from './print-error.ts'
import {
  childrenOf,
  type FileState,
  isSkipped,
  type RunState,
  rootOf,
  runStateFor,
  unhandledOrigin,
  unhandledType,
  type VitestAnnotation,
  type VitestRunFold,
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
 * `JUnitOptions` (junit.ts L51-L130). `outputFile` and `stdout` say where the document goes,
 * which `vitestReportFile` decides for the caller's `write`.
 * @public
 */
export interface VitestJUnitOptions {
  readonly outputFile?: string
  readonly stdout?: boolean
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
 * What the reporter needs of the run.
 * @public
 */
export interface VitestJUnitRun {
  /** Each project's root, by the project's place among the run's projects. */
  readonly roots: readonly string[]
  /** The root the report's paths are under (`ctx.config.root`). */
  readonly root: string
  /** Where the document goes once the run has ended. */
  readonly write: (xml: string) => void | Promise<void>
  /** The wall clock for `timestamp`; default `() => new Date()`. */
  readonly now?: () => Date
  /** A fold of the run registered before this reporter; without it the reporter folds its own. */
  readonly fold?: VitestRunFold
}

// https://gist.github.com/john-doherty/b9195065884cdbfd2017a4756e6409cc (junit.ts L176-L203)
const INVALID_XML =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Vitest's own pattern.
  /([\0-\x08\v\f\x0E-\x1F\uFFFD\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF])/g
const DISCOURAGED_XML = new RegExp(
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

function removeInvalidXMLCharacters(value: unknown, removeDiscouragedChars: boolean): string {
  const text = String(value || '').replace(INVALID_XML, '')
  return removeDiscouragedChars ? text.replace(DISCOURAGED_XML, '') : text
}

/**
 * `escapeXML` (junit.ts L205-L215).
 * @internal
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

const SECONDS = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 10 })

/**
 * `executionTime` (junit.ts L217-L222): seconds, up to ten fraction digits, no grouping.
 * @internal
 */
export function executionTime(durationMS: number): string {
  return SECONDS.format(durationMS / 1000)
}

/** A testcase of the report: a test, or a suite or file whose own errors fail it (`TaskWithMeta`). */
interface Case {
  readonly id: TaskId
  /** The name as written: the test's full title, or the suite's own name. */
  readonly name: string
  readonly leafName?: string
  readonly classname?: string
  readonly suitename?: string
  readonly errors: readonly SerializedError[]
  readonly failed: boolean
  readonly skipped: boolean
  readonly durationMs: number
  readonly annotations: readonly VitestAnnotation[]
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
  indent(): void {
    this.#depth++
  }
  unindent(): void {
    this.#depth--
  }
  element(name: string, attrs: Readonly<Record<string, unknown>>, children: () => void): void {
    const pairs: string[] = []
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined) continue
      pairs.push(`${key}="${escapeXML(value)}"`)
    }
    this.log(`<${name}${pairs.length > 0 ? ` ${pairs.join(' ')}` : ''}>`)
    this.indent()
    children()
    this.unindent()
    this.log(`</${name}>`)
  }
}

/** `applyTemplate` (junit.ts L352-L367): each `{key}` replaced, or the function called. */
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

/** What one document's writing reads. */
interface Context {
  readonly state: RunState
  readonly root: string
  readonly options: VitestJUnitOptions
  readonly host: string
  readonly now: () => Date
  readonly includeConsoleOutput: boolean
  readonly stackTrace: boolean
}

/**
 * Vitest's JUnit reporter as a neutral reporter: the document goes to `run.write` at `run:end`.
 * @public
 */
export function createVitestJUnit(run: VitestJUnitRun, options: VitestJUnitOptions = {}): Reporter {
  const includeConsoleOutput = options.includeConsoleOutput ?? true
  const { state, fold } = runStateFor(run.fold, run.roots, { logs: includeConsoleOutput })
  const context: Context = {
    state,
    root: run.root,
    options,
    host: options.hostname || osHostname(),
    now: run.now ?? (() => new Date()),
    includeConsoleOutput,
    stackTrace: options.stackTrace ?? true,
  }
  return {
    ...fold,
    name: 'vitest-junit',
    'run:end': async (summary) => {
      fold['run:end']?.(summary)
      await run.write(junitXml(context))
    },
  }
}

/** `flattenTasks` (junit.ts L159-L190) over the file's top-level tasks. */
function flatten(file: FileState, separator: string): Case[] {
  const cases: Case[] = []
  const walk = (node: TaskNode, base: string, suiteName: string): void => {
    const result = file.results.get(node.id)
    if (node.type === 'test') {
      cases.push({
        id: node.id,
        name: base ? `${base}${separator}${node.name}` : node.name,
        leafName: node.name,
        classname: base,
        suitename: suiteName,
        errors: result?.errors ?? [],
        failed: result?.state === 'fail',
        skipped: isSkipped(node, result),
        durationMs: result?.durationMs ?? 0,
        annotations: file.annotations.get(node.id) ?? [],
      })
      return
    }
    const nextBase = base ? `${base}${separator}${node.name}` : node.name
    for (const child of childrenOf(file, node.id)) walk(child, nextBase, suiteName || node.name)
  }
  for (const child of childrenOf(file, file.info.fileId)) walk(child, '', '')
  return cases
}

/** A suite or file reported as one failed testcase. */
function failedCase(
  id: TaskId,
  name: string,
  errors: readonly SerializedError[],
  result: Pick<TaskResult, 'durationMs'> | undefined,
): Case {
  return {
    id,
    name,
    errors,
    failed: true,
    skipped: false,
    durationMs: result?.durationMs ?? 0,
    annotations: [],
  }
}

/** The testcases of one file (`onTestRunEnd`'s `transformed`, junit.ts L552-L610). */
function casesOf(file: FileState, separator: string): Case[] {
  const cases = flatten(file, separator)
  // Suites with errors (a failed `beforeAll`/`afterAll`), the file's own first: `getSuites(file)`
  // holds the file.
  const fileErrors = file.loadFailed ? [] : (file.result?.errors ?? [])
  if (file.nodes.has(file.info.fileId) && fileErrors.length > 0) {
    cases.push(failedCase(file.info.fileId, file.info.path, fileErrors, file.result))
  }
  for (const id of file.order) {
    const node = file.nodes.get(id)
    const result = file.results.get(id)
    if (node?.type !== 'suite' || result === undefined || result.errors.length === 0) continue
    cases.push(failedCase(node.id, node.name, result.errors, result))
  }
  // A file that failed to load and has no tests is one failed testcase (junit.ts L581-L603).
  if (cases.length === 0 && file.result?.state === 'fail') {
    const errors = file.result.errors.length > 0 ? file.result.errors : file.collectErrors
    cases.push(failedCase(file.info.fileId, file.info.path, errors, file.result))
  }
  return cases
}

/** `onTestRunEnd` (junit.ts L543-L675). */
function junitXml(context: Context): string {
  const { state, root, options } = context
  const separator = options.ancestorSeparator ?? ' > '
  const out = new Writer()
  out.log('<?xml version="1.0" encoding="UTF-8" ?>')

  const transformed = [...state.files.values()]
    .filter((file) => file.result !== undefined)
    .map((file) => {
      const cases = casesOf(file, separator)
      const filepath = join(rootOf(state, file.info), file.info.path)
      const filename = relative(root, filepath)
      return {
        file,
        cases,
        failures: cases.filter((entry) => entry.failed).length,
        skipped: cases.filter((entry) => entry.skipped).length,
        filename,
        filepath,
        suiteName: suiteNameOf(file, filename, filepath, options),
      }
    })

  const unhandled = state.unhandled
  const totals = {
    name: options.suiteName || 'vitest tests',
    tests: transformed.reduce((sum, entry) => sum + entry.cases.length, 0) + unhandled.length,
    failures: transformed.reduce((sum, entry) => sum + entry.failures, 0),
    errors: unhandled.length,
    time: transformed.reduce((sum, entry) => sum + (entry.file.result?.durationMs ?? 0), 0),
  }

  // A plain byte compare, as Vitest sorts (junit.ts L629-L638).
  transformed.sort((a, b) => (a.suiteName < b.suiteName ? -1 : a.suiteName > b.suiteName ? 1 : 0))

  out.element('testsuites', { ...totals, time: executionTime(totals.time) }, () => {
    for (const entry of transformed) {
      out.element(
        'testsuite',
        {
          name: entry.suiteName,
          timestamp: context.now().toISOString(),
          hostname: context.host,
          tests: entry.cases.length,
          failures: entry.failures,
          errors: 0,
          skipped: entry.skipped,
          time: executionTime(entry.file.result?.durationMs ?? 0),
        },
        () => {
          for (const each of entry.cases) {
            writeCase(out, context, entry.file, each, entry.filename, entry.filepath)
          }
        },
      )
    }
    if (unhandled.length > 0) writeUnhandled(out, context)
  })
  return `${out.lines.join('\n')}\n`
}

/** `resolveSuiteNameTemplate` (junit.ts L438-L466). */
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

/** `writeTasks` (junit.ts L369-L436). */
function writeCase(
  out: Writer,
  context: Context,
  file: FileState,
  entry: Case,
  filename: string,
  filepath: string,
): void {
  const { options } = context
  // `{filename}` is `task.file.name`: the path from the file's own project root.
  const vars: VitestJUnitClassnameVariables = {
    filename: file.info.path,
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
      if (context.includeConsoleOutput) {
        const logs = file.logs.get(entry.id) ?? []
        for (const stream of ['stdout', 'stderr'] as const) {
          const own = logs.filter((log) => log.type === stream)
          if (own.length === 0) continue
          out.element(stream === 'stdout' ? 'system-out' : 'system-err', {}, () => {
            for (const log of own) out.raw(escapeXML(log.content))
          })
        }
      }
      if (entry.skipped) out.log('<skipped/>')
      // L410-L423: each `annotate()` as a property, its type the name and its message the value.
      if (entry.annotations.length > 0) {
        out.log('<properties>')
        out.indent()
        for (const annotation of entry.annotations) {
          out.log(
            `<property name="${escapeXML(annotation.type)}" value="${escapeXML(annotation.message)}">`,
          )
          out.log('</property>')
        }
        out.unindent()
        out.log('</properties>')
      }
      if (entry.failed) {
        const projectRoot = rootOf(context.state, file.info)
        for (const error of entry.errors) writeError(out, context, 'failure', error, projectRoot)
      }
    },
  )
}

/** `writeErrorElement` (junit.ts L468-L487). */
function writeError(
  out: Writer,
  context: Context,
  element: 'failure' | 'error',
  error: SerializedError,
  root: string,
  origin: VitestErrorOrigin = {},
): void {
  out.element(element, { message: error.message, type: error.name }, () => {
    if (!context.stackTrace) return
    out.raw(escapeXML(printVitestError(error, root, origin).output.trim()))
  })
}

/** `writeUnhandledErrorsTestsuite` (junit.ts L489-L541). */
function writeUnhandled(out: Writer, context: Context): void {
  const { state, root, options } = context
  const entries = state.unhandled.map((entry) => {
    const origin = unhandledOrigin(state, entry)
    const type = unhandledType(entry.origin)
    const key = `${origin.testPath ?? ''}\0${type}\0${entry.error.name}\0${entry.error.message}`
    return { entry, origin, type, key }
  })
  // Stable order across runs (L506-L511).
  entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  out.element(
    'testsuite',
    {
      name: 'vitest unhandled errors',
      timestamp: context.now().toISOString(),
      hostname: context.host,
      tests: entries.length,
      failures: 0,
      errors: entries.length,
      skipped: 0,
      time: '0',
    },
    () => {
      for (const { entry, origin, type } of entries) {
        const { error } = entry
        const title = type || error.name || 'Unhandled Error'
        // The owning module's project prints the error; else the root's.
        const projectRoot = entry.file === null ? root : rootOf(state, entry.file)
        out.element(
          'testcase',
          {
            classname: 'vitest unhandled errors',
            file:
              options.addFileAttribute && origin.testPath !== undefined
                ? relative(root, origin.testPath)
                : undefined,
            name: error.message ? `${title}: ${error.message}` : title,
            time: '0',
          },
          () => writeError(out, context, 'error', error, projectRoot, origin),
        )
      }
    },
  )
}
