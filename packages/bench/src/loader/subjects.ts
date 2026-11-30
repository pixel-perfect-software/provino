// What the loader benches that run a generated Jest project as child processes share
// (`ui-library`, `megamorphic`): who runs it and the command line each subject is started with.
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveRunnerPackage } from '@provino/harness'

/** Who runs: Jest, this tree's `provino jest`, or the baseline tree's. */
export type Subject = 'provino' | 'jest' | 'baseline'

/**
 * The arguments to `node` that run `subject` on the project's `jest.config.json` with `flags`:
 * Jest's bin, or `provino jest` from this tree's source or the `baseline` checkout's, after
 * `nodeFlags`.
 */
export function subjectArgs(
  subject: Subject,
  flags: readonly string[],
  baseline: string | undefined,
  nodeFlags: readonly string[] = [],
): string[] {
  if (subject === 'jest') {
    return [
      resolveRunnerPackage('jest', import.meta.url).bin,
      '--config',
      'jest.config.json',
      ...flags,
    ]
  }
  if (subject === 'baseline' && baseline === undefined) {
    throw new Error('the baseline subject needs a checkout')
  }
  const cli =
    subject === 'baseline' && baseline !== undefined
      ? join(baseline, 'packages', 'provino', 'src', 'cli.ts')
      : fileURLToPath(new URL('../../../provino/src/cli.ts', import.meta.url))
  return [
    ...nodeFlags,
    '--conditions=provino-source',
    cli,
    'jest',
    '--config',
    'jest.config.json',
    ...flags,
  ]
}

/** How a subject is named in the output. */
export function subjectLabel(subject: Subject): string {
  return subject === 'jest'
    ? `jest ${resolveRunnerPackage('jest', import.meta.url).version}`
    : subject === 'baseline'
      ? 'baseline'
      : 'provino jest'
}
