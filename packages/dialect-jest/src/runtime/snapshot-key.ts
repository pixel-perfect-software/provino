// Jest 30's snapshot keys (`@jest/snapshot-utils` 30.5.1 `src/utils.ts`, `normalizeTestNameForKey`,
// `denormalizeTestNameFromKey`, `testNameToKey`, `keyToTestName`), the Jest dialect's
// `snapshot.key` and `snapshot.keyToTestName` (compat): a line break in a test's name is written
// escaped in the key, so a `.snap` written by Jest 30 is read as Jest reads it. Recorded:
// `snapshot/newline-names-*`.
import type { SnapshotKey, SnapshotKeyToTestName } from '@provino/types'

const ESCAPED: Readonly<Record<string, string>> = { '\r\n': '\\r\\n', '\r': '\\r', '\n': '\\n' }
const UNESCAPED: Readonly<Record<string, string>> = { '\\r\\n': '\r\n', '\\r': '\r', '\\n': '\n' }

/**
 * Names the `count`-th snapshot of a test as Jest 30 does: `` `${fullName} ${count}` `` with each
 * `\r\n`, `\r` and `\n` in the name written as the two characters of its escape.
 * @public
 */
export const jestSnapshotKey: SnapshotKey = (fullName, count) =>
  `${fullName.replace(/\r\n|\r|\n/g, (match) => ESCAPED[match] ?? match)} ${count}`

/**
 * Reads a key back to its test's name as Jest 30 does: the count goes, and every escaped line
 * break is a line break again. A name that held a backslash and an `n` of its own reads back
 * with a line break there, as in Jest.
 * @public
 */
export const jestSnapshotKeyToTestName: SnapshotKeyToTestName = (key) =>
  key.replace(/ \d+$/, '').replace(/\\r\\n|\\r|\\n/g, (match) => UNESCAPED[match] ?? match)
