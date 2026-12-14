// `.swcrc` lookup. @swc/jest 0.2.39 reads `.swcrc` at the working directory when its options are
// empty (JSONC, `index.js` L115-132), and swc itself looks for one from the file's directory when
// given a filename (`@swc/types` L285-286). The chain from the file's directory to the file
// system's root is hashed either way, so a wrong guess about swc's own default only costs misses.
import { join } from 'node:path'
import { hashParts } from '../../cache/fingerprint.ts'
import type { KeyContext } from './context.ts'
import { createUpwardDigest, type UpwardDigest } from './upward.ts'

export function createSwcrcDigest(ctx: KeyContext): UpwardDigest {
  return createUpwardDigest((directory) => {
    const text = ctx.readText(join(directory, '.swcrc'))
    return text === null ? '-' : hashParts([text])
  })
}
