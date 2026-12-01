// Which jsdom of the peer range a test can load on this Node. jsdom 31 declares its own
// `engines.node` (`^22.22.2 || ^24.15.0 || >=26.0.0`), which CI's Node 22.15 leg is outside, so a
// case on 31 runs only when the running Node satisfies the range its package.json states.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

type Version = readonly [number, number, number]

function parse(text: string): Version {
  const [major = 0, minor = 0, patch = 0] = text
    .replace(/^[^\d]*/, '')
    .split('.')
    .map(Number)
  return [major, minor, patch]
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

/** Whether `version` satisfies `range`: `||` alternatives of `^x.y.z` and `>=x.y.z` (all jsdom uses). */
export function satisfiesNode(version: string, range: string): boolean {
  const at = parse(version)
  return range.split('||').some((part) => {
    const bound = part.trim()
    const from = parse(bound)
    if (compare(at, from) < 0) return false
    return bound.startsWith('^') ? at[0] === from[0] : bound.startsWith('>=')
  })
}

/** The `engines.node` range a jsdom alias's package.json declares. */
export function jsdomEngine(alias: string): string {
  const path = createRequire(import.meta.url).resolve(`${alias}/package.json`)
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { engines?: { node?: string } }
  return manifest.engines?.node ?? '*'
}

/** `undefined` when this Node can run the jsdom alias, else why a case on it is skipped. */
export function skipReason(
  alias: string,
  node: string = process.versions.node,
): string | undefined {
  const range = jsdomEngine(alias)
  if (range === '*' || satisfiesNode(node, range)) return undefined
  return `needs Node ${range}, this is ${node}`
}
