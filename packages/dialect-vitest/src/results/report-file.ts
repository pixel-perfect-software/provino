// Where one of Vitest's document reporters writes (`json`, `junit`): its own `outputFile`, else the
// run's `outputFile` (`getOutputFile`, utils/config-helpers.ts L7-L20), else stdout where the
// reporter offers it (junit's `stdout`), else `<root>/.vitest/<name>/output.<ext>`
// (`createReport(name)`); a written file is followed by Vitest's `<NAME> report written to <path>`.
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

/**
 * What decides where a report goes.
 * @public
 */
export interface VitestReportFileOptions {
  /** The run's root: a relative `outputFile` is from it. */
  readonly root: string
  /** The reporter's name (`json`, `junit`): its `outputFile` key and its directory. */
  readonly name: string
  /** The default file's extension (`json`, `xml`). */
  readonly extension: string
  /** The reporter's own `outputFile` option. */
  readonly own?: unknown
  /** `outputFile` from the command line or the config: a path, or one per reporter name. */
  readonly outputFile: unknown
  /** Write to stdout when no file is named (junit's `stdout`). */
  readonly stdout?: boolean
  /** Vitest's `logger.log`: a line on stdout. */
  readonly log: (text: string) => void | Promise<void>
}

/** `getOutputFile(config, name)`: a plain `outputFile`, else its key for the reporter. */
function outputFileOf(outputFile: unknown, name: string): string | undefined {
  if (typeof outputFile === 'string') return outputFile
  if (typeof outputFile === 'object' && outputFile !== null) {
    const own = (outputFile as Readonly<Record<string, unknown>>)[name]
    return typeof own === 'string' ? own : undefined
  }
  return undefined
}

/**
 * The write of one report: the path it goes to (`undefined` for stdout) and the write itself.
 * @public
 */
export function vitestReportFile(options: VitestReportFileOptions): {
  readonly path: string | undefined
  readonly write: (text: string) => Promise<void>
} {
  const named =
    (typeof options.own === 'string' ? options.own : undefined) ??
    outputFileOf(options.outputFile, options.name)
  const path =
    named !== undefined
      ? resolve(options.root, named)
      : options.stdout === true
        ? undefined
        : resolve(options.root, '.vitest', options.name, `output.${options.extension}`)
  return {
    path,
    write: async (text) => {
      if (path === undefined) {
        await options.log(text.endsWith('\n') ? text.slice(0, -1) : text)
        return
      }
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, text, 'utf-8')
      await options.log(`${options.name.toUpperCase()} report written to ${path}`)
    },
  }
}
