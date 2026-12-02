import { realpathSync } from 'node:fs'

/**
 * `path` as the file system has it (symlinks resolved), or `fallback` when it can't be resolved
 * (it does not exist): jest-config's `tryRealpath`.
 * @internal
 */
export function realPathOr(path: string, fallback: string = path): string {
  try {
    return realpathSync(path)
  } catch {
    return fallback
  }
}
