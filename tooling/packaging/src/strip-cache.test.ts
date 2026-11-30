// The strip cache (`tooling/provino/strip-cache.ts`), which CI's Node 22.15 test legs load through
// `NODE_OPTIONS`: a miss strips and stores, a hit returns the same text, positions and untouched
// files are as Node gives them, and Node 24 and later, which cache stripped output themselves, are left alone.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'provino'
import { scratchDir } from './test-support.ts'
import { ROOT } from './workspace.ts'

const MODULE = join(ROOT, 'tooling', 'provino', 'strip-cache.ts')
const { createStripCache, needsStripCache } = (await import(pathToFileURL(MODULE).href)) as {
  createStripCache(
    directory: string,
    version?: string,
  ): { strip(source: string): string | undefined; readonly stats: { hits: number; misses: number } }
  needsStripCache(version: string): boolean
}

const SOURCE = 'export const answer: number = 42\nexport function id<T>(x: T): T {\n  return x\n}\n'

describe('needsStripCache', () => {
  it('is on for the Node versions that strip without caching, off from 24', () => {
    expect(needsStripCache('v22.15.0')).toBe(true)
    expect(needsStripCache('v22.22.0')).toBe(true)
    expect(needsStripCache('v23.11.0')).toBe(true)
    expect(needsStripCache('v24.0.0')).toBe(false)
    expect(needsStripCache('v26.1.0')).toBe(false)
  })
})

describe('createStripCache', () => {
  it('strips on a miss and returns the same text from disk on a hit, in a new instance too', () => {
    const dir = scratchDir('strip-cache')
    const first = createStripCache(dir)
    const stripped = first.strip(SOURCE)
    expect(stripped).toBe(stripTypeScriptTypes(SOURCE))
    expect(first.stats).toEqual({ hits: 0, misses: 1 })
    expect(first.strip(SOURCE)).toBe(stripped)
    expect(first.stats).toEqual({ hits: 1, misses: 1 })
    const second = createStripCache(dir)
    expect(second.strip(SOURCE)).toBe(stripped)
    expect(second.stats).toEqual({ hits: 1, misses: 0 })
    expect(readdirSync(dir)).toHaveLength(1)
  })

  it('keeps every position: same length, same line breaks', () => {
    const stripped = createStripCache(scratchDir('strip-cache')).strip(SOURCE) ?? ''
    expect(stripped.length).toBe(SOURCE.length)
    expect(stripped.split('\n').map((line) => line.length)).toEqual(
      SOURCE.split('\n').map((line) => line.length),
    )
  })

  it('keys by Node version, so another version never reads this one’s entry', () => {
    const dir = scratchDir('strip-cache')
    createStripCache(dir, 'v22.15.0').strip(SOURCE)
    const other = createStripCache(dir, 'v22.16.0')
    other.strip(SOURCE)
    expect(other.stats).toEqual({ hits: 0, misses: 1 })
  })

  it('leaves source Node cannot strip to Node, and writes nothing for it', () => {
    const dir = scratchDir('strip-cache')
    const cache = createStripCache(dir)
    expect(cache.strip('enum Color { Red }\nexport { Color }\n')).toBeUndefined()
    expect(readdirSync(dir)).toHaveLength(0)
  })
})

describe('installStripCache in a process of its own', () => {
  it('loads a TypeScript module and a CommonJS one through the cache with the same results and stack positions', () => {
    const cache = scratchDir('strip-cache-dir')
    const project = scratchDir('strip-cache-project', {
      'dep.ts': 'export const dep: number = 1\n',
      'cjs.cts': 'const x: number = 2\nmodule.exports = x\n',
      'main.ts': [
        "import { createRequire } from 'node:module'",
        "import { dep } from './dep.ts'",
        'const require = createRequire(import.meta.url)',
        'let line = 0',
        'try { null.x } catch (error) { line = Number(/main\\.ts:(\\d+):/.exec(String((error as Error).stack))?.[1]) }',
        "console.log(JSON.stringify({ dep, cjs: require('./cjs.cts'), line }))",
        '',
      ].join('\n'),
      'start.ts': [
        `import { installStripCache } from ${JSON.stringify(pathToFileURL(MODULE).href)}`,
        `installStripCache(${JSON.stringify(cache)})`,
        "await import('./main.ts')",
        '',
      ].join('\n'),
    })
    const spawn = (args: readonly string[]) =>
      spawnSync(process.execPath, [...args], { cwd: project, encoding: 'utf8' })
    const plain = spawn([join(project, 'main.ts')])
    expect(plain.status).toBe(0)
    const cold = spawn([join(project, 'start.ts')])
    expect(cold.status).toBe(0)
    expect(cold.stdout).toBe(plain.stdout)
    const entries = readdirSync(cache)
    expect(entries.length).toBeGreaterThanOrEqual(3)
    const warm = spawn([join(project, 'start.ts')])
    expect(warm.stdout).toBe(plain.stdout)
    expect(readdirSync(cache)).toEqual(entries)
  })
})
