// The note a file that went back to its transformer leaves in the cache, under the key its
// stand-in attempt would have used, so a warm run skips the attempt. It is a record with one
// warning whose message starts with a marker no other record carries.
import type { TransformRecord } from '@provino/types'
import { emptyRecord } from '../../internal/records.ts'

const PREFIX = 'provino:stand-in-fallback:'

/** The note for `filename`, which went back to its transformer because of `reason`. */
export function fallbackNote(key: string, filename: string, reason: string): TransformRecord {
  return emptyRecord(
    [{ severity: 'warning', code: 'PARSE_ERROR', message: `${PREFIX}${filename}\t${reason}` }],
    key,
  )
}

/** Whether `record` is such a note. */
export function isFallbackNote(record: TransformRecord): boolean {
  return record.diagnostics.some((entry) => entry.message.startsWith(PREFIX))
}
