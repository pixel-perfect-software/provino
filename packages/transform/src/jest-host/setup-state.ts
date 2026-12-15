// What decides whether a kept transform service may serve a later run: the dependencies it was
// started under (the lockfile, the root `package.json`, the transformer packages' versions), what
// the keys of the setup read (configuration files, options), and the environment variables they
// read. The coordinator takes the thread it has when all three are the same and starts a new one
// when any differs.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SerializedTransformConfig } from '@provino/types'
import { hashParts } from '../cache/fingerprint.ts'
import { lockfileHash } from '../cache/maintenance.ts'
import { createKeyer } from './keyer.ts'
import { locationOf } from './load.ts'

/**
 * What a transform setup is, for the reuse of a service.
 * @internal
 */
export interface TransformSetupState {
  /** A hash of the dependency generation and of what the setup's keys read. */
  readonly token: string
  /** The environment variables the setup's keys read, sorted. */
  readonly envNames: readonly string[]
}

function textOf(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** The `version` of the nearest package.json above `path`, or `''`. */
function packageVersionAbove(path: string): string {
  let dir = dirname(path)
  for (;;) {
    const text = textOf(join(dir, 'package.json'))
    if (text !== '') {
      try {
        const parsed: unknown = JSON.parse(text)
        const version = (parsed as { version?: unknown }).version
        return typeof version === 'string' ? version : ''
      } catch {
        return ''
      }
    }
    const parent = dirname(dir)
    if (parent === dir) return ''
    dir = parent
  }
}

/**
 * Reads the setup's state from disk with a keyer of its own, so nothing a running service has
 * remembered is in it.
 * @internal
 */
export function describeTransformSetup(
  root: string,
  config: SerializedTransformConfig,
): TransformSetupState {
  const keyer = createKeyer(config)
  const token = hashParts([
    'setup-state',
    lockfileHash(root) ?? 'no-lockfile',
    textOf(join(root, 'package.json')),
    ...config.rules.map((rule) => packageVersionAbove(locationOf(rule.transformer.module))),
    keyer.inputsDigest(),
  ])
  return { token, envNames: keyer.envNames() }
}
