// U2/T11.13: a command line's file filters over the files a project's rules found. Jest's are
// regular expressions (`TestPathPatterns`, jest-pattern 30.5.2) tested on the path, or exact paths
// (`--runTestsByPath`); `substring` is Vitest's (project.ts L413-L423, T11.16), and so is `pathLine`
// (`file:line`), which also names lines (`resolveLocations`).
import { isAbsolute, relative, resolve } from 'node:path'
import type { FileFilter } from '@provino/types'
import type { DiscoveredFile } from './discover.ts'
import { OrchestratorError } from './errors.ts'

/**
 * Where a filter's paths start.
 * @public
 */
export interface SelectOptions {
  /** The project root: a regex filter that is not an absolute path sees the path relative to it. */
  readonly rootDir: string
  /** Where an exact path (`--runTestsByPath`) that is relative starts: the process's directory. */
  readonly cwd: string
}

/**
 * A pattern as Jest tests it: case-insensitive, and a leading `./` anchors it to the start of the
 * path relative to the root (jest-pattern's "special case: ./foo.spec.js should match
 * /^foo.spec.js/ after stripping root dir"). POSIX separators only: Windows is not supported yet.
 */
function toRegex(pattern: string): RegExp {
  const source = pattern.replace(/^\.\//, '^')
  try {
    return new RegExp(source, 'i')
  } catch (cause) {
    throw new OrchestratorError(
      'ORCH_BAD_PATTERN',
      `the test path pattern ${JSON.stringify(pattern)} is not a valid regular expression`,
      { cause },
    )
  }
}

/**
 * The files `filters` keep, in their order. No filter keeps every file. Regular-expression filters
 * are Jest's `TestPathPatterns`: a file is kept when any of them matches its path relative to the
 * root (its absolute path, for a pattern that is itself absolute) or its absolute path
 * (`TestPathPatternsExecutor.isMatch`). Exact-path filters (`--runTestsByPath`) keep the file at each resolved path, and
 * take over: Jest ignores its patterns then. A substring filter keeps a file whose path relative
 * to the root holds it, or holds it resolved from `cwd` and made relative to the root; an absolute
 * one keeps the files below it. Never the absolute path, so a word of the root's own path selects
 * nothing. `ignoreCase` folds both sides. A `pathLine` filter selects files as a substring filter
 * does (Vitest's `globTestSpecifications` globs the path part of every filter alike); which lines
 * of a file run is `resolveLocations`.
 * @public
 */
export function selectFiles(
  files: readonly DiscoveredFile[],
  filters: readonly FileFilter[],
  options: SelectOptions,
): readonly DiscoveredFile[] {
  if (filters.length === 0) return files
  const exact = filters.filter((filter) => filter.kind === 'path')
  if (exact.length > 0) {
    const wanted = new Set(exact.map((filter) => resolve(options.cwd, filter.value)))
    return files.filter((file) => wanted.has(file.path))
  }
  const patterns = filters
    .filter((filter) => filter.kind === 'regex')
    .map((filter) => ({ regex: toRegex(filter.value), absolute: isAbsolute(filter.value) }))
  const substrings = filters
    .filter((filter) => filter.kind === 'substring' || filter.kind === 'pathLine')
    .map((filter) => substringMatcher(filter, options))
  return files.filter((file) => {
    const relativePath = relative(options.rootDir, file.path)
    // The absolute path always counts; the path from the root only for a pattern that is not
    // itself absolute.
    return (
      patterns.some(
        ({ regex, absolute }) => regex.test(file.path) || (!absolute && regex.test(relativePath)),
      ) || substrings.some((matches) => matches(file.path, relativePath))
    )
  })
}

/**
 * The lines each file runs at under `pathLine` filters, by the file's absolute path: a filter
 * counts for the file its path part resolves to from `cwd` (the whole path, case-sensitive, as
 * Vitest's `groupFilters` over `resolve(process.cwd(), filename)`, `specifications.ts` L51-L53), in
 * the order the filters came, each line once. A filter whose file is none of `paths` (the files
 * the run found, absolute) is `ORCH_LOCATION_FILE_NOT_FOUND`, as Vitest throws before any file
 * runs (`specifications.ts` L82-L86); its `file` is the path from `cwd`. Which files are selected is
 * `selectFiles`, which folds case for a filter that says so (Vitest's `filterFiles` folds both sides).
 * @public
 */
export function resolveLocations(
  paths: Iterable<string>,
  filters: readonly FileFilter[],
  cwd: string,
): ReadonlyMap<string, readonly number[]> {
  const found = new Set(paths)
  const lines = new Map<string, number[]>()
  for (const filter of filters) {
    if (filter.kind !== 'pathLine') continue
    const path = resolve(cwd, filter.value)
    if (!found.has(path)) {
      const file = relative(cwd, path)
      throw new OrchestratorError(
        'ORCH_LOCATION_FILE_NOT_FOUND',
        `no test file ${file} for the location filter`,
        { file },
      )
    }
    const own = lines.get(path) ?? []
    lines.set(path, own)
    if (filter.line !== undefined && !own.includes(filter.line)) own.push(filter.line)
  }
  return lines
}

/** A `substring` filter as a test of a file's absolute path and its path from the root. */
function substringMatcher(
  filter: FileFilter,
  options: SelectOptions,
): (path: string, relativePath: string) => boolean {
  const fold =
    filter.ignoreCase === true ? (text: string) => text.toLowerCase() : (text: string) => text
  const own = fold(filter.value)
  // `relative` drops a trailing slash; a filter that ends in one keeps it, so `src/` is not `srcx/`.
  const fromCwdPath = relative(options.rootDir, resolve(options.cwd, filter.value))
  const fromCwd = fold(
    fromCwdPath !== '' && filter.value.endsWith('/') ? `${fromCwdPath}/` : fromCwdPath,
  )
  const absolute = isAbsolute(filter.value)
  return (path, relativePath) => {
    if (absolute && path.startsWith(filter.value)) return true
    const text = fold(relativePath)
    return text.includes(own) || (fromCwd !== '' && text.includes(fromCwd))
  }
}
