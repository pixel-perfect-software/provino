// The record of a file that has no code: a transformer that threw, or a note that a file went back
// to its transformer. Both carry only diagnostics (and, for the note, the key it is stored under).
import type { TransformDiagnostic, TransformRecord } from '@provino/types'

/** A record with no code, imports or map, only `diagnostics`, stored under `cacheKey`. */
export function emptyRecord(
  diagnostics: readonly TransformDiagnostic[],
  cacheKey: string,
): TransformRecord {
  return {
    code: '',
    map: null,
    format: 'unknown',
    imports: [],
    staticMocks: [],
    hasTopLevelAwait: false,
    hasDynamicImport: false,
    lateDeps: [],
    diagnostics,
    cacheKey,
    fromCache: false,
  }
}
