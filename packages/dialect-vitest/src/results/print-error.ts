// Vitest 5.0.5's printed error, as `capturePrintError` gives it (packages/vitest/src/node/printError.ts
// L45-L267, with `showCodeFrame: false`): what its junit reporter puts in a `<failure>` and its
// github-actions reporter in an annotation. Colours are off (`tinyrainbow` under NO_COLOR, and
// every caller strips them), so the text is plain.
import { existsSync } from 'node:fs'
import { isAbsolute, relative } from 'node:path'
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

/**
 * `capturePrintError(error, ctx, { showCodeFrame: false })`: `<name>: <message>`, the diff, each
 * frame as ` ❯ [method ]<path from root>:<line>:<column>`, a blank line after them, then each
 * cause as `Caused by: …`. The nearest frame is the first in a file of the project that exists,
 * where Vitest asks its module graph whether it transformed the file.
 * @public
 */
export function printVitestError(error: SerializedError, root: string): VitestPrintedError {
  const lines: string[] = []
  const nearest = printInner(error, root, lines, false)
  return { output: lines.join(''), nearest }
}

function printInner(
  error: SerializedError,
  root: string,
  out: string[],
  isCause: boolean,
): VitestStackFrame | undefined {
  const name = isCause ? `Caused by: ${error.name || 'Error'}` : error.name || 'Unknown Error'
  // `printErrorMessage` (L378-L390): an error with no message prints itself.
  out.push(error.message ? `${name}: ${error.message}\n` : `${error.stack ?? name}\n`)
  if (error.diff) out.push(`\n${error.diff}\n\n`)
  const frames = stackFrames(error)
  const nearest = frames.find(
    (frame) =>
      !frame.file.includes('/node_modules/') &&
      frame.file.startsWith(root) &&
      existsSync(frame.file),
  )
  for (const frame of frames) {
    const path = relative(root, frame.file)
    out.push(
      ` ❯ ${[frame.method, `${path}:${frame.line}:${frame.column}`].filter(Boolean).join(' ')}\n`,
    )
  }
  if (frames.length > 0) out.push('\n')
  if (error.cause !== undefined) printInner(error.cause, root, out, true)
  return nearest
}
