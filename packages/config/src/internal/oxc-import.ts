// A TypeScript config Node can't take (T1.4, DV21's native half): the pieces of `load.ts`'s
// `importWithTypeScriptFallback`. Nothing here is exported from the package.

import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isRecord } from './input.ts'

/** The extensions of a TypeScript config. */
export const TS_EXTENSIONS: ReadonlySet<string> = new Set(['.ts', '.mts', '.cts'])

/** What Node says when it can't take a TypeScript file's syntax as it is. */
const NODE_REFUSALS: ReadonlySet<string> = new Set([
  'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX',
  'ERR_INVALID_TYPESCRIPT_SYNTAX',
])

/** Whether `error`, or a cause of it, is one of Node's refusals of a TypeScript file's syntax. */
export function isNodeRefusal(error: unknown): boolean {
  for (let e = error, depth = 0; isRecord(e) && depth < 5; e = e.cause, depth++) {
    if (typeof e.code === 'string' && NODE_REFUSALS.has(e.code)) return true
  }
  return false
}

/** A file URL's own text: no query, no hash. */
function bare(url: string): string {
  return url.replace(/[?#].*$/, '')
}

/**
 * The query the Oxc pass gives each file it reaches, so Node keys it apart from its own attempt.
 * Node 22.15 keeps a module whose load failed (its refusal of a helper's `enum`) in its load
 * cache by URL, and an import of that URL again rethrows the cached failure without calling a
 * load hook; Node 24 and later drop it. One fixed value, so two Oxc loads of a config share a
 * helper as two of Node's own loads do.
 */
const OXC_QUERY = 'provino-oxc'

/** `url` with `OXC_QUERY` added to its query. */
function oxcUrl(url: string): string {
  const parsed = new URL(url)
  parsed.searchParams.set(OXC_QUERY, '')
  return parsed.href
}

/** A cheap test on the URL's text: a TypeScript file that isn't a package's. */
function isOwnTypeScript(url: string): boolean {
  return (
    /\.[cm]?ts(?:[?#]|$)/.test(url) && url.startsWith('file:') && !url.includes('/node_modules/')
  )
}

/**
 * Hooks for one load of `file`, scoped to what that load reaches: a file is in scope when the
 * config itself, or a file already in scope, imports or requires it. A concurrent load of another
 * config, or any import that isn't reached from this one, is left to Node and to the other loads'
 * own hooks. `onLoad` sees each in-scope TypeScript file's load and may replace its result.
 */
function registerScopedHooks(
  file: string,
  onLoad: (
    url: string,
    loaded: { format?: string | null | undefined; source?: unknown },
  ) => { format?: string | null | undefined; source?: unknown; shortCircuit?: boolean } | undefined,
  mode: 'before' | 'after',
  rekey = false,
): { deregister(): void } {
  const entry = pathToFileURL(file).href
  const reached = new Set<string>([entry])
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context)
      if (bare(specifier) === entry) return result
      if (context.parentURL === undefined || !reached.has(bare(context.parentURL))) return result
      reached.add(bare(result.url))
      // `rekey`: an `import` of a file of the project gets a URL of its own (`OXC_QUERY`). A
      // `require` keeps its URL: the CommonJS loader keys by file name, and drops a failed entry.
      if (
        rekey &&
        result.url.startsWith('file:') &&
        !result.url.includes('/node_modules/') &&
        !context.conditions.includes('require')
      ) {
        return { ...result, url: oxcUrl(result.url) }
      }
      return result
    },
    load(url, context, nextLoad) {
      if (!isOwnTypeScript(url) || !reached.has(bare(url))) return nextLoad(url, context)
      if (mode === 'before') {
        const own = onLoad(url, {})
        if (own !== undefined) return own as ReturnType<typeof nextLoad>
        return nextLoad(url, context)
      }
      const loaded = nextLoad(url, context)
      return (onLoad(url, loaded) ?? loaded) as ReturnType<typeof nextLoad>
    },
  })
}

/**
 * Watches Node's own attempt at a TypeScript config for the first moment any code of it can have
 * run. Node reads and strips every file of the static ESM graph before it evaluates any, so a
 * refusal that comes before that moment has run nothing; a file loaded after it (a `require` or a
 * dynamic `import()`) is loaded by code that is already running. `started` turns true when a
 * file of the config's graph is first evaluated: each in-scope file's text is given a leading
 * statement that says so (on its first line, so no later line moves). A file that can't take one
 * (a shebang, a directive prologue) counts as started when it is loaded.
 */
export function watchNodeAttempt(file: string): {
  readonly started: () => boolean
  stop(): void
} {
  const key = Symbol.for(`provino.config-started.${crypto.randomUUID()}`)
  const marker = `globalThis[Symbol.for(${JSON.stringify(key.description)})]=true;`
  let loadedUnmarked = false
  const hooks = registerScopedHooks(
    file,
    (_url, loaded) => {
      if (loaded.source === undefined || loaded.source === null) return undefined
      const text =
        typeof loaded.source === 'string'
          ? loaded.source
          : Buffer.from(loaded.source as Uint8Array).toString('utf8')
      if (/^\s*(?:#!|['"]use )/.test(text)) {
        loadedUnmarked = true
        return undefined
      }
      return { ...loaded, source: marker + text }
    },
    'after',
  )
  return {
    started: () => loadedUnmarked || Reflect.get(globalThis, key) === true,
    stop() {
      hooks.deregister()
      Reflect.deleteProperty(globalThis, key)
    },
  }
}

/** Whether Oxc's output for a file is CommonJS: the extension, the record, or the code itself. */
function emitsCommonJs(filename: string, recordFormat: string, code: string): boolean {
  const extension = extname(filename)
  if (extension === '.cts') return true
  if (extension === '.mts') return false
  if (recordFormat === 'cjs') return true
  // `import x = require()` and `export =` leave no module syntax and write `module.exports`.
  return !/^(?:import|export)\s/m.test(code) && /\bmodule\.exports\b|\brequire\(/.test(code)
}

/**
 * Imports a TypeScript config through Provino's own Oxc transform: while the import runs, a
 * synchronous load hook gives Node the transformed text of the `.ts`, `.mts` and `.cts` files
 * this load reaches (the config and the local helpers it imports), with an inline source map so a
 * stack points at the file's own lines. `@provino/transform` (and Oxc with it) loads only here.
 */
export async function importViaOxc(
  file: string,
  importFresh: (file: string) => Promise<unknown>,
): Promise<unknown> {
  const { createPipeline } = await import('@provino/transform')
  const pipeline = createPipeline({
    root: dirname(file),
    typescript: 'oxc',
    tsconfig: 'auto',
    hoist: null,
    cache: false,
    // The cache is off, so the key this names is never used: skip hashing the package's code.
    codeIdentity: 'none',
  })
  const hooks = registerScopedHooks(
    file,
    (url) => {
      const filename = fileURLToPath(bare(url))
      const record = pipeline.transform({
        filename,
        source: readFileSync(filename, 'utf8'),
        role: 'source',
        consumer: 'import',
        instrument: false,
      })
      const failure = record.diagnostics.find((d) => d.severity === 'error')
      if (failure !== undefined) {
        throw new SyntaxError(
          `${filename}:${failure.loc?.line ?? 1}:${failure.loc?.column ?? 1}: ${failure.message}`,
        )
      }
      const map =
        record.map === null
          ? ''
          : `\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(record.map)).toString('base64')}`
      return {
        format: emitsCommonJs(filename, record.format, record.code) ? 'commonjs' : 'module',
        source: record.code + map,
        shortCircuit: true,
      }
    },
    'before',
    true,
  )
  try {
    return await importFresh(file)
  } finally {
    hooks.deregister()
  }
}
