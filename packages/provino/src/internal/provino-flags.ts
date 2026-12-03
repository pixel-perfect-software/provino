// Provino's own flags on a `provino jest` command line, which Jest's parser would refuse as unknown:
// taken out before it sees the rest.

import { DEFAULT_BLOB_DIR } from '@provino/reporters'
import type { ProvinoChoiceOptions } from '../types.ts'
import { canonicalFlag, isBare, PROVINO_FLAG_ALIASES } from './merge-flags.ts'
import { UsageError } from './usage-error.ts'
import { viewsOf } from './views.ts'

/**
 * What `takeProvinoFlags` took out of a `provino jest` command line, and the rest for Jest.
 * @internal
 */
export interface ProvinoFlags {
  /** Jest's own arguments, in order. */
  readonly rest: readonly string[]
  /** `--timings <file>`. */
  readonly timingsFile: string | undefined
  /** `--update-timings`. */
  readonly updateTimings: boolean
  /** `--merge-reports [dir]`: play the blob reports in `dir`, run no test. */
  readonly mergeReports: string | undefined
  /** `--blob-dir <dir>`: where the `blob` reporter writes. */
  readonly blobDir: string | undefined
  /** `--no-emoji`: the `provino` reporter draws plain symbols. */
  readonly noEmoji: boolean
  /** `--tree` and `--map`: the views the `provino` reporter prints; `{}` when neither is given. */
  readonly views: ProvinoChoiceOptions
}

/**
 * Takes Provino's own `--timings <file>` / `--timings=<file>`, `--update-timings`, `--no-emoji`,
 * `--tree`, `--map`, `--merge-reports [dir]` and `--blob-dir <dir>` out of a `provino jest` command line, since Jest's parser would refuse them
 * as unknown flags.
 * Everything after a `--` is Jest's (a path pattern named like a flag is a pattern), and a
 * `--timings` whose value is missing, empty or another flag is a usage error, so it never takes the
 * next flag.
 * @internal
 */
export function takeProvinoFlags(args: readonly string[]): ProvinoFlags {
  const rest: string[] = []
  let timingsFile: string | undefined
  let updateTimings = false
  let noEmoji = false
  let tree = false
  let map = false
  let mergeReports: string | undefined
  let blobDir: string | undefined
  // `--timings=-x` names a file called `-x`; the next argument of `--timings x` that starts with `-` is a flag.
  const needsValue = (
    flag: string,
    noun: string,
    value: string | undefined,
    spaced: boolean,
  ): string => {
    if (spaced ? isBare(value) : value === '') throw new UsageError(`${flag} needs ${noun}`)
    return value as string
  }
  for (let index = 0; index < args.length; index++) {
    const raw = args[index] as string
    if (raw === '--') {
      rest.push(...args.slice(index))
      break
    }
    const arg = canonicalFlag(raw, PROVINO_FLAG_ALIASES)
    if (arg === '--update-timings') {
      updateTimings = true
    } else if (arg === '--no-emoji') {
      noEmoji = true
    } else if (arg === '--tree') {
      tree = true
    } else if (arg === '--map') {
      map = true
    } else if (arg === '--merge-reports') {
      // A bare flag (last, or before another flag) is the default directory.
      const next = args[index + 1]
      mergeReports = isBare(next) ? DEFAULT_BLOB_DIR : (args[++index] as string)
    } else if (arg.startsWith('--merge-reports=')) {
      mergeReports = needsValue(
        '--merge-reports',
        'a directory',
        arg.slice('--merge-reports='.length),
        false,
      )
    } else if (arg === '--blob-dir') {
      blobDir = needsValue('--blob-dir', 'a directory', args[++index], true)
    } else if (arg.startsWith('--blob-dir=')) {
      blobDir = needsValue('--blob-dir', 'a directory', arg.slice('--blob-dir='.length), false)
    } else if (arg === '--timings') {
      timingsFile = needsValue('--timings', 'the path of a timings file', args[++index], true)
    } else if (arg.startsWith('--timings=')) {
      timingsFile = needsValue(
        '--timings',
        'the path of a timings file',
        arg.slice('--timings='.length),
        false,
      )
    } else {
      rest.push(raw)
    }
  }
  return {
    rest,
    timingsFile,
    updateTimings,
    mergeReports,
    blobDir,
    noEmoji,
    views: viewsOf(tree, map),
  }
}
