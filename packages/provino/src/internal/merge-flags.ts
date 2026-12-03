// `--merge-reports [dir]`: the one flag of Provino's with an optional value, which `parseArgs`
// has no form for, and what may not be given beside it.
import { DEFAULT_BLOB_DIR } from '@provino/reporters'
import { UsageError } from './usage-error.ts'

/**
 * The camelCase spellings of Provino's own kebab-case flags, each with the flag it stands for, as
 * the flags taken from Jest are camelCase (`--maxWorkers`). `provino run` and `provino jest` both take them.
 * @internal
 */
export const PROVINO_FLAG_ALIASES: ReadonlyMap<string, string> = new Map([
  ['--updateTimings', '--update-timings'],
  ['--mergeReports', '--merge-reports'],
  ['--blobDir', '--blob-dir'],
])

/**
 * A flag written as one of `aliases` (`--blobDir out` or `--blobDir=out`) as the flag it stands for.
 * @internal
 */
export function canonicalFlag(arg: string, aliases: ReadonlyMap<string, string>): string {
  const equals = arg.indexOf('=')
  const name = equals < 0 ? arg : arg.slice(0, equals)
  const canonical = aliases.get(name)
  return canonical === undefined ? arg : canonical + arg.slice(name.length)
}

/**
 * Whether the argument after a flag is no value of it: there is none, it is empty, or it is a flag.
 * @internal
 */
export function isBare(next: string | undefined): boolean {
  return next === undefined || next === '' || next.startsWith('-')
}

/**
 * `--merge-reports` with no value (the last argument, or one followed by a flag) becomes
 * `--merge-reports=blob-report`. `--merge-reports=<dir>` and `--merge-reports <dir>` are left alone;
 * to merge with the default directory before a test path pattern, give it as `=blob-report`.
 * The caller gives the flags only (what comes before a `--`).
 * @internal
 */
export function withMergeDefault(flags: readonly string[]): string[] {
  return flags.map((arg, index) =>
    arg === '--merge-reports' && isBare(flags[index + 1])
      ? `--merge-reports=${DEFAULT_BLOB_DIR}`
      : arg,
  )
}

/**
 * Refuses what can't go with `--merge-reports` (a `UsageError` naming each): it runs no test, so
 * watch mode, a shard, the timings file and its update have nothing to act on. `run()`,
 * `provino run` and `provino jest` all ask it (`executeProject`, and `provino jest` before its
 * watch loop, which never reaches `executeProject`). The `blob` reporter beside it is
 * `reportersFor`'s refusal.
 * @internal
 */
export function checkMergeReports(options: {
  readonly mergeReports: string | undefined
  readonly watch: boolean
  readonly shard: boolean
  readonly timingsFile: boolean
  readonly updateTimings: boolean
}): void {
  if (options.mergeReports === undefined) return
  if (options.mergeReports === '') throw new UsageError('--merge-reports needs a directory')
  const refused = [
    ...(options.watch ? ['--watch'] : []),
    ...(options.shard ? ['--shard'] : []),
    ...(options.timingsFile ? ['--timings'] : []),
    ...(options.updateTimings ? ['--update-timings'] : []),
  ]
  if (refused.length > 0) {
    throw new UsageError(
      `--merge-reports runs no test, so ${refused.join(', ')} ${refused.length === 1 ? 'has' : 'have'} nothing to act on`,
    )
  }
}
