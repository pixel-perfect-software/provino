// A cache for Node's type stripping, for the Node versions that don't have one (below 24).
//
// Node 22.15 strips TypeScript on every load: `esm/translators.js` runs amaro each time, and the
// compile cache holds only V8's compile of the stripped JavaScript. Node 24.0 and later keep the
// stripped text in the compile cache itself (`lib/internal/modules/typescript.js` calls
// `getCompileCacheEntry` and `saveCompileCacheEntry`), so this file does nothing there. CI's Node
// 22.15 test legs start many processes on Provino's TypeScript source; each strips every file
// again. Loaded with `--import` through `NODE_OPTIONS`, a synchronous `load` hook returns the
// stripped text from a directory shared by those processes, keyed by a hash of the node version
// and the source. Strip-only keeps every position, so stack traces are the ones Node would give.
//
// It acts only when `PROVINO_TEST_COMPILE_CACHE` names a directory (CI sets it), writing under
// `<directory>/strip`. Test infrastructure: no package imports it.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'

/** The first Node major that caches stripped output itself. */
const NATIVE_CACHE_MAJOR = 24

/** Whether this Node strips TypeScript without caching the result. */
export function needsStripCache(version: string): boolean {
  const major = Number(version.replace(/^v/, '').split('.')[0])
  return Number.isInteger(major) && major < NATIVE_CACHE_MAJOR
}

/** Counts, for the unit test. */
export interface StripCacheStats {
  hits: number
  misses: number
}

/**
 * A function that strips TypeScript types from `source`, reading and writing `directory`: the
 * same text `stripTypeScriptTypes` gives, from disk when an earlier call (in any process) made it.
 * Returns `undefined` for source Node can't strip (syntax that needs a transform), so the caller
 * leaves the error to Node.
 */
export function createStripCache(
  directory: string,
  version: string = process.version,
): { strip(source: string): string | undefined; readonly stats: StripCacheStats } {
  mkdirSync(directory, { recursive: true })
  const stats: StripCacheStats = { hits: 0, misses: 0 }
  return {
    stats,
    strip(source) {
      const key = createHash('sha256').update(version).update('\0').update(source).digest('hex')
      const file = join(directory, `${key}.js`)
      try {
        const cached = readFileSync(file, 'utf8')
        stats.hits++
        return cached
      } catch {
        // not cached yet
      }
      let stripped: string
      const emit = process.emitWarning
      // `stripTypeScriptTypes` warns that it is experimental; a load by Node's own path does not.
      process.emitWarning = ((...args: unknown[]) => {
        if (String(args[0]).includes('stripTypeScriptTypes')) return
        return (emit as (...rest: unknown[]) => void).apply(process, args)
      }) as typeof process.emitWarning
      try {
        stripped = stripTypeScriptTypes(source)
      } catch {
        return undefined
      } finally {
        process.emitWarning = emit
      }
      stats.misses++
      const temporary = `${file}.${process.pid}.tmp`
      try {
        writeFileSync(temporary, stripped)
        renameSync(temporary, file)
      } catch {
        // an unwritable cache costs speed only
      }
      return stripped
    },
  }
}

/** Registers the `load` hook; returns its `dispose`. */
export function installStripCache(directory: string): () => void {
  const cache = createStripCache(directory)
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context)
      const { format, source } = result
      if (format !== 'module-typescript' && format !== 'commonjs-typescript') return result
      if (source === undefined || source === null) return result
      const text = typeof source === 'string' ? source : new TextDecoder().decode(source)
      const stripped = cache.strip(text)
      if (stripped === undefined) return result
      return {
        ...result,
        format: format === 'module-typescript' ? 'module' : 'commonjs',
        source: stripped,
      }
    },
  })
  return () => hooks.deregister()
}

const shared = process.env.PROVINO_TEST_COMPILE_CACHE
if (shared !== undefined && shared !== '' && needsStripCache(process.version)) {
  installStripCache(join(shared, 'strip'))
}
