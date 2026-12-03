import { isAbsolute, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type {
  FileInfo,
  Reporter,
  ReportPolicy,
  SerializedError,
  SourceLocation,
} from '@provino/types'
import { createCollector, type FileRecord, outcomeOf, suiteErrorsOf } from '../internal/collect.ts'
import { posixRelative } from '../internal/posix-relative.ts'
import { errorLocation } from '../internal/views/location.ts'
import type { TextSink } from '../sink.ts'
import { formatErrors, testTitle } from '../text/format.ts'

/**
 * Options for `githubActionsReporter`.
 * @public
 */
export interface GitHubActionsReporterOptions {
  /** Where the annotations go, usually `process.stdout`. */
  readonly stream: TextSink
  /**
   * The repository's root (`GITHUB_WORKSPACE`): annotation paths are relative to it, as GitHub
   * wants them. Default: the project root, which is right for a project at the repository's root.
   */
  readonly workspace?: string
}

/**
 * What the host that builds the reporter adds: the `report` slice (the separator that joins a
 * test's `describe` titles and its own). A reporter built through `provino/reporters` gets the
 * neutral one.
 * @public
 */
export interface HostGitHubActionsReporterOptions extends GitHubActionsReporterOptions {
  readonly report: ReportPolicy
}

/** A workflow command's data: `%`, carriage return and line feed escaped (`@actions/core`'s `escapeData`). */
function escapeData(text: string): string {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
}

/** A workflow command's property: as data, and `:` and `,` too (`escapeProperty`). */
function escapeProperty(text: string): string {
  return escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C')
}

/**
 * The GitHub Actions reporter: an error annotation (`::error file=...,line=...,title=...::message`)
 * for each failed test, for a file that failed to run and for an error outside any file, as the
 * runner turns them into annotations on the run and the pull request's files. It prints nothing
 * else, so it runs beside another reporter. The annotation points at the line of the error's top
 * frame, else the test's own line, else just the file. Printed as each file ends.
 * @public
 */
export function githubActionsReporter(options: HostGitHubActionsReporterOptions): Reporter {
  const { stream, report } = options
  // An annotation holds no console output, so none is kept; a file's record is freed as it ends.
  const { record, handlers, release, isReleased } = createCollector({ console: false })

  /** The path GitHub wants: relative to the workspace, with `/`. */
  function repositoryPath(file: string): string {
    const absolute = isAbsolute(file) ? file : join(record.root, file)
    return posixRelative(options.workspace ?? record.root, absolute)
  }

  function annotation(
    title: string,
    errors: readonly SerializedError[],
    fallback: SourceLocation | null,
    file: FileInfo | undefined,
  ): string {
    const [first] = errors
    const where = (first === undefined ? undefined : errorLocation(first)) ?? fallback ?? undefined
    const path = where?.file ?? file?.path
    const properties = [
      ...(path === undefined ? [] : [`file=${escapeProperty(repositoryPath(path))}`]),
      ...(where === undefined ? [] : [`line=${where.line}`, `col=${where.column}`]),
      `title=${escapeProperty(stripVTControlCharacters(title))}`,
    ].join(',')
    return `::error ${properties}::${escapeData(stripVTControlCharacters(formatErrors(errors)))}\n`
  }

  function fileAnnotations(
    file: FileInfo,
    entry: FileRecord | undefined,
    own: readonly SerializedError[],
  ): string[] {
    const lines: string[] = []
    if (entry === undefined)
      return own.length === 0 ? lines : [annotation(file.path, own, null, file)]
    for (const test of entry.tests.values()) {
      const { failed, errors } = outcomeOf(entry, test)
      if (!failed || errors.length === 0) continue
      lines.push(annotation(testTitle(report, test.fullName), errors, test.location, file))
    }
    const fileErrors = [...own, ...suiteErrorsOf(entry), ...entry.unhandled]
    if (fileErrors.length > 0) lines.push(annotation(file.path, fileErrors, null, file))
    return lines
  }

  return {
    name: 'github-actions',

    ...handlers,

    async unhandled(file, event) {
      if (file !== null && isReleased(file.fileId)) {
        // Its annotations are written and its record gone: this one goes out now, on the file.
        await stream.write(annotation(file.path, [event.error], null, file))
        return
      }
      handlers.unhandled(file, event)
    },

    async 'file:end'(result) {
      handlers['file:end'](result)
      const lines = fileAnnotations(
        result.file,
        record.files.get(result.file.fileId),
        result.errors,
      )
      release(result.file.fileId)
      if (lines.length > 0) await stream.write(lines.join(''))
    },

    async error(error, origin) {
      handlers.error(error, origin)
      await stream.write(annotation(`Provino: ${origin} error`, [error], null, undefined))
    },

    async 'run:end'(summary) {
      const lines = summary.unhandled.map((error) =>
        annotation('Unhandled error', [error], null, undefined),
      )
      if (lines.length > 0) await stream.write(lines.join(''))
    },
  }
}
