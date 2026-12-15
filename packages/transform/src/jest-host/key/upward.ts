// A digest over a chain of directories, nearest first, each contributing its own part. The part of
// each directory is memoised, and so is the digest from there up, so a thousand files in one tree
// cost one walk.
import { dirname } from 'node:path'
import { hashParts } from '../../cache/fingerprint.ts'
import { type Declined, isDeclined } from './context.ts'

export interface UpwardDigest {
  /**
   * The digest of `directory` and its parents up to and including `stopAt` (or the file system's
   * root when it is `null`).
   */
  (directory: string, stopAt: string | null): string | Declined
}

export function createUpwardDigest(own: (directory: string) => string | Declined): UpwardDigest {
  const memo = new Map<string, string | Declined>()
  function digest(directory: string, stopAt: string | null): string | Declined {
    const key = `${directory}\0${stopAt ?? ''}`
    const known = memo.get(key)
    if (known !== undefined) return known
    const mine = own(directory)
    let result: string | Declined
    if (isDeclined(mine)) result = mine
    else {
      const parent = dirname(directory)
      if (directory === stopAt || parent === directory) result = hashParts([mine])
      else {
        const above = digest(parent, stopAt)
        result = isDeclined(above) ? above : hashParts([mine, above])
      }
    }
    memo.set(key, result)
    return result
  }
  return digest
}
