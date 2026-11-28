// Vitest 5.0.5's printed error, as `capturePrintError` gives it (packages/vitest/src/node/printError.ts
// L45-L267, with `showCodeFrame: false`): what its junit reporter puts in a `<failure>` and its
// github-actions reporter in an annotation. Colours are off (`tinyrainbow` under NO_COLOR, and
// every caller strips them), so the text is plain.
import { existsSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SerializedError } from '@provino/types'

/**
 * One stack frame, as `@vitest/utils/source-map`'s `parseSingleStack` reads a V8 line.
 * @public
 */
export interface VitestStackFrame {
  readonly method: string
  readonly file: string
  readonly line: number
  readonly column: number
}

/**
 * What Vitest's runtime tags an unhandled error with (`errorCatcher.ts`): the file that ran
 * (`VITEST_TEST_PATH`, absolute) and the test that ran last (`VITEST_TEST_NAME`).
 * @public
 */
export interface VitestErrorOrigin {
  readonly testPath?: string
  readonly testName?: string
}

/**
 * The printed error and the frame Vitest names as the error's place (`nearest`).
 * @public
 */
export interface VitestPrintedError {
  readonly output: string
  readonly nearest: VitestStackFrame | undefined
}

/**
 * Where this package's own files are in a checkout (`<repo>/packages/`), so their frames are left
 * out as Vitest leaves out its own (`defaultStackIgnorePatterns`); `undefined` from an install.
 */
const PROVINO_PACKAGES: string | undefined = (() => {
  try {
    const path = fileURLToPath(import.meta.url).replaceAll('\\', '/')
    return /^(.*\/packages\/)[^/]+\/(?:src|dist)\//.exec(path)?.[1]
  } catch {
    return undefined
  }
})()

/**
 * `defaultStackIgnorePatterns` (@vitest/utils source-map.ts) plus Provino's own packages, which
 * stand where Vitest's `dist` does in a Vitest run.
 */
const IGNORED: readonly RegExp[] = [
  /\/vitest\/dist\//,
  /\/vitest-[\w-]+\/dist\//,
  /\/@vitest\/[\w-]+\/dist\//,
  /node:[\w/]+/,
  /__vitest_test__/,
  /__vitest_browser__/,
  /\/deps\/[^/]*vitest/,
  /\/node_modules\/(?:provino|@provino\/[^/]+)\//,
]

function isIgnored(file: string, packages: string | undefined): boolean {
  if (IGNORED.some((pattern) => pattern.test(file))) return true
  if (packages === undefined) return false
  const at = file.indexOf(packages)
  return at !== -1 && /^[^/]+\/(?:src|dist)\//.test(file.slice(at + packages.length))
}

const FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/

/** A V8 frame line as `parseSingleStack` reads it; `undefined` for a line that names no file. */
export function parseFrame(line: string): VitestStackFrame | undefined {
  const match = FRAME.exec(line)
  if (match === null) return undefined
  const [, rawMethod = '', rawFile = '', line_ = '0', column = '0'] = match
  let file = rawFile.replace(/^async /, '')
  if (file.startsWith('file://')) {
    try {
      file = fileURLToPath(file)
    } catch {
      return undefined
    }
  }
  if (file.startsWith('<') || file === 'native' || !isAbsolute(file)) return undefined
  const method = rawMethod.replace(/^async /, '').replace(/^Object\.<anonymous>$/, '')
  return { method, file, line: Number(line_), column: Number(column) }
}

/** The error's frames, Vitest's and Provino's own left out (`parseErrorStacktrace`). */
export function stackFrames(
  error: SerializedError,
  packages: string | undefined = PROVINO_PACKAGES,
): VitestStackFrame[] {
  const frames: VitestStackFrame[] = []
  for (const line of (error.stack ?? '').split('\n')) {
    const frame = parseFrame(line)
    if (frame !== undefined && !isIgnored(frame.file.replaceAll('\\', '/'), packages)) {
      frames.push(frame)
    }
  }
  return frames
}

/** The fields of a thrown value Vitest prints that Provino's `SerializedError` doesn't name. */
interface PrintedFields {
  readonly codeFrame?: unknown
  readonly frame?: unknown
}

/**
 * `capturePrintError(error, ctx, { showCodeFrame: false })` (printError.ts L111-L267):
 * `<name>: <message>`, an own `codeFrame`, the diff, then an own `frame` or each stack frame as
 * ` ❯ [method ]<path from root>:<line>:<column>` and a blank line after them, the lines naming
 * where an unhandled error came from (`origin`), then each cause as `Caused by: …`. The nearest
 * frame is the first in an existing file under the root, outside `node_modules`, where Vitest
 * asks its module graph whether it transformed the file.
 * @public
 */
export function printVitestError(
  error: SerializedError,
  root: string,
  origin: VitestErrorOrigin = {},
): VitestPrintedError {
  const lines: string[] = []
  const frames = stackFrames(error)
  const under = root.endsWith(sep) ? root : `${root}${sep}`
  const nearest = frames.find(
    (frame) =>
      !frame.file.includes('/node_modules/') &&
      frame.file.startsWith(under) &&
      existsSync(frame.file),
  )
  printInner(error, root, lines, frames, origin)
  return { output: lines.join(''), nearest }
}

function printInner(
  error: SerializedError,
  root: string,
  out: string[],
  frames: readonly VitestStackFrame[],
  origin: VitestErrorOrigin,
): void {
  // `printErrorMessage` (L378-L390): an error with no message prints itself.
  const name = error.name || 'Unknown Error'
  out.push(error.message ? `${name}: ${error.message}\n` : `${error.stack ?? name}\n`)
  const { codeFrame, frame } = error as SerializedError & PrintedFields
  if (typeof codeFrame === 'string' && codeFrame !== '') out.push(`${codeFrame}\n\n`)
  if (error.diff) out.push(`\n${error.diff}\n\n`)
  if (typeof frame === 'string' && frame !== '') out.push(`${frame}\n`)
  else {
    for (const each of frames) {
      const path = relative(root, each.file)
      out.push(
        ` ❯ ${[each.method, `${path}:${each.line}:${each.column}`].filter(Boolean).join(' ')}\n`,
      )
    }
    if (frames.length > 0) out.push('\n')
  }
  if (origin.testPath !== undefined) {
    out.push(
      `This error originated in "${relative(root, origin.testPath)}" test file. It doesn't mean the error was thrown inside the file itself, but while it was running.\n`,
    )
  }
  if (origin.testName !== undefined) {
    out.push(
      `The last test to run before this error was "${origin.testName}". This means either:` +
        '\n- the error was thrown while Vitest was running this test, or' +
        '\n- the error was thrown after the test completed, and this was the most recent test at that point.\n',
    )
  }
  const cause: unknown = error.cause
  if (cause === undefined || cause === null) return
  // L247-L262: a cause that is no object prints as its text; one with no name is `Caused by`.
  const shown: SerializedError =
    typeof cause !== 'object'
      ? { name: 'Caused by', message: String(cause), stack: String(cause) }
      : 'name' in cause && typeof cause.name === 'string'
        ? { ...(cause as SerializedError), name: `Caused by: ${cause.name}` }
        : { ...(cause as SerializedError), name: 'Caused by' }
  printInner(shown, root, out, stackFrames(shown), {})
}
