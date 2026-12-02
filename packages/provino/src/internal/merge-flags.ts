// `--merge-reports [dir]`: the one flag of Provino's with an optional value, which `parseArgs`
// has no form for. A bare one takes the blob reporter's default directory.

/**
 * The directory `blob` writes and `--merge-reports` reads when none is named.
 * @internal
 */
export const DEFAULT_BLOB_DIR = 'blob-report'

/**
 * `--merge-reports` with no value (the last argument, or one followed by a flag) becomes
 * `--merge-reports=blob-report`. `--merge-reports=<dir>` and `--merge-reports <dir>` are left alone;
 * to merge with the default directory before a test path pattern, give it as `=blob-report`.
 * Arguments from a `--` on are not looked at.
 * @internal
 */
export function withMergeDefault(args: readonly string[]): string[] {
  const out: string[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] as string
    if (arg === '--') {
      out.push(...args.slice(index))
      break
    }
    const next = args[index + 1]
    out.push(
      arg === '--merge-reports' && (next === undefined || next.startsWith('-') || next === '')
        ? `--merge-reports=${DEFAULT_BLOB_DIR}`
        : arg,
    )
  }
  return out
}
