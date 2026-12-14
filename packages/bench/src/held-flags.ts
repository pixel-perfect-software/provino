import type { HeldCommand } from '@provino/harness/corpus'
import { BenchError } from './errors.ts'

/** The flags a run that reads Jest's report adds, which the subject's own argv must not already set. */
const ADDED_FLAGS = [
  ['--json'],
  ['--outputFile'],
  ['--maxWorkers', '-w'],
  ['--runInBand', '-i'],
] as const

/**
 * Refuses (`BENCH_INVALID_SPEC`) a subject whose own argv already sets a flag the run adds (the
 * report flags, the worker flags), so the run never has two of one, whichever wins. `purpose`
 * completes "which … sets itself" in the message: a profiled run, the floor pass.
 * @public
 */
export function checkAddedFlags(
  command: HeldCommand,
  subject: string,
  purpose: string = 'a profiled run',
): void {
  for (const names of ADDED_FLAGS) {
    const found = command.args.find((arg) =>
      names.some((name) => arg === name || arg.startsWith(`${name}=`)),
    )
    if (found !== undefined) {
      throw new BenchError(
        'BENCH_INVALID_SPEC',
        `${subject}'s argv already has ${found}, which ${purpose} sets itself (--json, --outputFile, and --maxWorkers or --runInBand)`,
      )
    }
  }
}
