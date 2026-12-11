// Kept out of `guards.ts`, which the timed children's modules import: this one loads the harness.
import { HarnessError } from '@provino/harness'
import { BenchError } from '../errors.ts'
import { errorMessage } from './guards.ts'

/**
 * Why something failed, as a report line: `<code>: <message>` for the bench's and the harness's
 * own errors, whose codes are stable, else the message alone.
 * @internal
 */
export function failureReason(error: unknown): string {
  return error instanceof BenchError || error instanceof HarnessError
    ? `${error.code}: ${error.message}`
    : errorMessage(error)
}
