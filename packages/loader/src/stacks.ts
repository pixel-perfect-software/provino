// Source-mapped stacks (T2.9's consumer): a frame in a module the loader compiled is reported at
// its place in the file as written, not in the code the loader ran. That code is the transform's
// output (Oxc's reprint, a project's Jest transformer, the hoister's moves and late imports) in
// module-runner form, so its lines and columns are not the file's: the import rewrite alone puts
// every import on one line of its own, above everything, so a frame below the imports is off by
// about as many lines as the imports took. Each record keeps the map composed back to the source
// (`Loader.getSourceMap`), and `compile` reports line 1 in the body's own columns, so a frame's
// position is a position in the code that map starts from.
import { readFileSync } from 'node:fs'
import { SourceMap, type SourceMapping } from 'node:module'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import type { Loader, ModuleId, SourceMapV3 } from '@provino/types'
import { decodeDataUrl } from './internal/source.ts'
import { pathOfUrl } from './internal/url.ts'

/** Words that start an expression but name nothing a frame could be called after. */
const RESERVED: ReadonlySet<string> = new Set([
  'new',
  'throw',
  'await',
  'yield',
  'return',
  'typeof',
  'void',
  'delete',
  'function',
  'class',
  'async',
  'this',
  'super',
  'import',
  'if',
  'for',
  'while',
  'switch',
  'try',
  'catch',
  'var',
  'let',
  'const',
  'null',
  'true',
  'false',
  'in',
  'of',
  'do',
  'else',
  'with',
])

type PrepareStackTrace = (error: Error, sites: NodeJS.CallSite[]) => unknown

/**
 * The registered symbol the installed formatter carries its frame mapper under: `(sites) => sites`,
 * each mapped as `.stack` maps it. Code that swaps the formatter out to read structured call sites
 * (the coordinator's `--detectOpenHandles`, in the process an inline worker runs in) finds it on the
 * formatter it swapped out, so it never imports the loader.
 */
export const MAP_CALL_SITES: unique symbol = Symbol.for('provino.mapCallSites')

/** How `installSourceMappedStacks` reads a frame. */
export interface StackOptions {
  /**
   * `mapped-name` names a frame after the name its map holds at the frame's own position
   * (`ModulePolicy.stackFrameNames`) and lays every async frame out without V8's `async` prefix, as
   * `@jest/source-map` does; `engine` (the default) keeps the name and the layout V8 gave it.
   */
  readonly frameNames?: 'mapped-name' | 'engine'
  /**
   * The runner's own files (`ModulePolicy.stackRunnerFrames`: `hide`). When given, a frame in a
   * file it answers `true` for, below the first frame in a file it answers `false` for (or with
   * no file), is left out of the stack; a module this loader compiled is never one. Asked once
   * per file name, and only when a stack is formatted.
   */
  readonly runnerFile?: (file: string) => boolean
  /**
   * The line above the frames (`ModulePolicy.stackHeader`). `name-message`: `<name>: <message>`
   * from the error's `name` (`Error` when missing or empty) and `message` (empty when missing), as
   * Jest's source-map support writes it. `engine` (the default): the header the formatter found
   * writes (Node's: `Error` for an empty message, `[ERR_X]` after a Node error's name).
   */
  readonly header?: 'name-message' | 'engine'
}

/**
 * Installs an `Error.prepareStackTrace` that maps each frame in a module `loader` compiled through
 * that module's source map, then formats the stack with the formatter it found (Node's own, which
 * keeps Node's header for its coded errors; with `header: 'name-message'` the header is
 * `name: message` instead, as Jest's formatter writes it). A frame keeps its file and its function name; only
 * its line and column change, and only when the map has a segment on the frame's own line at or
 * before its column (the lookup `source-map-support` and `@jridgewell/trace-mapping` make). A
 * frame the map can't place, or one in a file the loader didn't compile, stays as V8 gave it.
 * With Node's source maps on (`process.sourceMapsEnabled`), a frame in a file the loader compiled
 * then goes through the map the file names itself (its `sourceMappingURL` comment), as Node maps
 * a file it loaded: Node never sees the loader's `vm` scripts, so its `module.findSourceMap` has
 * none for them. A file Node loaded is left to Node's formatter, which maps it. Off, the cost is
 * one flag read per stack (D115, `speed`).
 * With `runnerFile`, the runner's own frames below the first frame that is not one are left out
 * of the formatted stack (not of what the frame mapper returns); a stack never read costs nothing.
 * The formatter also carries the frame mapper itself, under `MAP_CALL_SITES`. It stays in
 * place while code sets `Error.prepareStackTrace` to something that is not a function (a library
 * that clears it around a stack read): the property is an accessor that answers with this
 * formatter then, so such a stack is still mapped. A function written to it is the formatter
 * until something else is written, and gets V8's call sites unmapped. Returns the uninstall,
 * which puts the previous formatter back if this one is still installed and nothing else was
 * written since, else leaves what was written as a plain value.
 * Process-wide: the worker installs it once, after it made its loader.
 * @public
 */
export function installSourceMappedStacks(
  loader: Pick<Loader, 'getSourceMap'>,
  options: StackOptions = {},
): () => void {
  const renames = options.frameNames === 'mapped-name'
  const previous = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
  // The formatter found, whether a plain value or another accessor (an outer worker's, in band).
  const format: unknown = Error.prepareStackTrace
  const decoded = new WeakMap<SourceMapV3, SourceMap | null>()

  /** The decoded map of the module V8 calls `file`, or `null` when it has none or it can't be read. */
  function mapOf(file: string): SourceMap | null {
    const map = loader.getSourceMap(file as ModuleId)
    if (map === null) return null
    let sourceMap = decoded.get(map)
    if (sourceMap === undefined) {
      try {
        // Node's payload, without the sources' text: a lookup reads only the mappings.
        sourceMap = new SourceMap({
          version: map.version,
          file: map.file ?? '',
          sourceRoot: map.sourceRoot ?? '',
          sources: map.sources.map((source) => source ?? ''),
          sourcesContent: [],
          names: [...map.names],
          mappings: map.mappings,
        })
      } catch {
        sourceMap = null
      }
      decoded.set(map, sourceMap)
    }
    return sourceMap
  }

  const sourceLines = new WeakMap<SourceMapV3, Map<number, readonly string[]>>()

  /**
   * The name Jest's source-map support would give the frame: the map's own `names` entry, or, when
   * the map has none (Oxc's don't), the identifier the original source holds at the mapped
   * position, which is where Babel puts one. A reserved word (`new`, `throw`) isn't one.
   */
  function nameAt(file: string, entry: Partial<SourceMapping>): string | null {
    // Node's `SourceMapping` carries the map's `name`, which its types leave out.
    const named = (entry as { readonly name?: unknown }).name
    if (typeof named === 'string' && named !== '') return named
    const raw = loader.getSourceMap(file as ModuleId)
    if (raw === null || typeof entry.originalSource !== 'string') return null
    const index = raw.sources.indexOf(entry.originalSource)
    const content = index === -1 ? undefined : raw.sourcesContent?.[index]
    if (typeof content !== 'string') return null
    let byIndex = sourceLines.get(raw)
    if (byIndex === undefined) {
      byIndex = new Map()
      sourceLines.set(raw, byIndex)
    }
    let lines = byIndex.get(index)
    if (lines === undefined) {
      lines = content.split('\n')
      byIndex.set(index, lines)
    }
    const text = lines[entry.originalLine ?? -1]
    if (text === undefined) return null
    const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(entry.originalColumn ?? 0))?.[0]
    return word === undefined || RESERVED.has(word) ? null : word
  }

  const ownMaps = new WeakMap<SourceMapV3, OwnMap | null>()

  /**
   * The map the file at `file` names itself (its last `sourceMappingURL` comment), read once per
   * record the loader holds for it, so a recompiled file is read again. `null` when it has none
   * or it can't be read.
   */
  function ownMapOf(file: string, record: SourceMapV3): OwnMap | null {
    let own = ownMaps.get(record)
    if (own === undefined) {
      // A record whose map already ends past the file (a hosted transformer that read the file's
      // own map, as babel-jest does) is placed at the original source: no second step.
      own = endsAtFile(file, record) ? readOwnMap(file) : null
      ownMaps.set(record, own)
    }
    return own
  }

  /** `site` moved on through the map its file names itself (see `installSourceMappedStacks`). */
  function ownMapped(site: NodeJS.CallSite, file: string): NodeJS.CallSite {
    const record = loader.getSourceMap(file as ModuleId)
    // A file Node loaded is Node's: its formatter, which this one hands the frames to, maps it.
    if (record === null) return site
    const own = ownMapOf(file, record)
    if (own === null) return site
    const line = site.getLineNumber()
    const column = site.getColumnNumber()
    if (line === null || column === null) return site
    const entry: Partial<SourceMapping> = own.map.findEntry(line - 1, column - 1)
    if (!isPlaced(entry) || entry.originalSource === '') return site
    return new MappedCallSite(
      site,
      entry.originalLine + 1,
      entry.originalColumn + 1,
      null,
      own.source(entry.originalSource),
    )
  }

  /** `site` mapped by the loader's map, then, when `throughOwn`, by the file's own. */
  function mapped(site: NodeJS.CallSite, throughOwn: boolean): NodeJS.CallSite {
    // A throw here would replace the whole stack with it: any failure leaves the frame as it was.
    try {
      if (site.isNative()) return site
      // An eval frame is no file the maps know, but Jest's source-map support lays it out as any
      // other frame with a source, so an awaiting one loses its `async` too.
      if (site.isEval()) return renames ? withoutAsync(site) : site
      const file: unknown = site.getFileName()
      if (typeof file !== 'string') return site
      const moved = loaderMapped(site, file)
      // A frame the loader's map can't place is in the compiled code's coordinates, which the
      // file's own map doesn't describe.
      const placed = throughOwn && moved !== site ? ownMapped(moved, file) : moved
      return renames ? withoutAsync(placed) : placed
    } catch {
      return site
    }
  }

  function loaderMapped(site: NodeJS.CallSite, file: string): NodeJS.CallSite {
    const line = site.getLineNumber()
    const column = site.getColumnNumber()
    if (line === null || column === null) return site
    const sourceMap = mapOf(file)
    if (sourceMap === null) return site
    const entry: Partial<SourceMapping> = sourceMap.findEntry(line - 1, column - 1)
    // `findEntry` takes the nearest segment at or before the position even on an earlier line;
    // only one on the frame's own line places it, as in the other source-map readers.
    if (entry.generatedLine !== line - 1 || !isPlaced(entry)) return site
    const name = renames ? nameAt(file as ModuleId, entry) : null
    return new MappedCallSite(site, entry.originalLine + 1, entry.originalColumn + 1, name)
  }

  const mappedByLoader = (site: NodeJS.CallSite): NodeJS.CallSite => mapped(site, false)
  const mappedThroughOwn = (site: NodeJS.CallSite): NodeJS.CallSite => mapped(site, true)

  /** Every frame mapped; Node's source-map flag is read once per stack. */
  function mapSites(sites: readonly NodeJS.CallSite[]): NodeJS.CallSite[] {
    return sites.map(process.sourceMapsEnabled ? mappedThroughOwn : mappedByLoader)
  }

  const runnerFile = options.runnerFile
  /** Each file name's answer from `runnerFile`, asked once. */
  const runnerAnswers = new Map<string, boolean>()

  /** Whether `site` is in one of the runner's own files, never a module this loader compiled. */
  function isRunnerSite(runnerFile: (file: string) => boolean, site: NodeJS.CallSite): boolean {
    try {
      const file: unknown = site.getFileName()
      if (typeof file !== 'string' || file === '') return false
      let answer = runnerAnswers.get(file)
      if (answer === undefined) {
        answer = runnerFile(file)
        runnerAnswers.set(file, answer)
      }
      return answer && loader.getSourceMap(file as ModuleId) === null
    } catch {
      return false
    }
  }

  /** Whether `site` is Node's own (`node:`) or the engine's (no file: `new Promise`, a native call). */
  function isNodeSite(site: NodeJS.CallSite): boolean {
    try {
      const file: unknown = site.getFileName()
      return typeof file !== 'string' || file === '' || file.startsWith('node:')
    } catch {
      return false
    }
  }

  /**
   * `sites` without the runner's frames below the first frame that is not one (`runnerFile`),
   * each mapped as `mapSites` maps it. A frame of Node's or the engine's right below a left-out
   * frame goes too: it called the runner's own work, not the project's. That is how a test's stack
   * reads the same whoever resumed the runner's `await`: Node's tick queue
   * (`processTicksAndRejections`, between the runner's frames) or a microtask checkpoint with no
   * frame at all, which depends on what else was queued.
   */
  function shownSites(sites: readonly NodeJS.CallSite[]): NodeJS.CallSite[] {
    if (runnerFile === undefined) return mapSites(sites)
    const map = process.sourceMapsEnabled ? mappedThroughOwn : mappedByLoader
    const shown: NodeJS.CallSite[] = []
    let below = false
    let leftOut = false
    for (const site of sites) {
      if (below && (isRunnerSite(runnerFile, site) || (leftOut && isNodeSite(site)))) {
        leftOut = true
        continue
      }
      leftOut = false
      below ||= !isRunnerSite(runnerFile, site)
      shown.push(map(site))
    }
    return shown
  }

  /** The stack as the formatter found writes it. */
  const formatted = (error: Error, frames: NodeJS.CallSite[]): unknown =>
    typeof format === 'function'
      ? (format as PrepareStackTrace)(error, frames)
      : defaultFormat(error, frames)
  const nameMessage = options.header === 'name-message'

  const prepareStackTrace = Object.assign(
    (error: Error, sites: NodeJS.CallSite[]): unknown => {
      const text = formatted(error, shownSites(sites))
      return nameMessage ? withNameMessageHeader(error, text, formatted) : text
    },
    { [MAP_CALL_SITES]: mapSites },
  )

  // What code last wrote to `Error.prepareStackTrace`; this formatter until someone writes.
  let written: unknown = prepareStackTrace
  // An accessor, not a value: code that clears the formatter for a moment (a UI library's
  // development build does, around its component-stack read) must not lose the mapping. In Jest
  // the test's context then has no formatter, and Node formats with the one the runner installed
  // in its own context, which maps; here there is one realm, so the read answers with this
  // formatter while what was written is no function. A function written is the formatter, and
  // V8 hands it the raw call sites, as a test's own formatter gets them under Jest. Node reads the
  // property once or twice per formatted stack: the getter is all the hot path pays.
  const read = (): unknown => (typeof written === 'function' ? written : prepareStackTrace)
  function write(this: unknown, value: unknown): void {
    // A subclass's own formatter (`class E extends Error {}; E.prepareStackTrace = f`) stays its
    // own, as it did when the property was a plain value.
    if (this !== Error) {
      Object.defineProperty(this, 'prepareStackTrace', {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      })
      return
    }
    written = value
  }
  Object.defineProperty(Error, 'prepareStackTrace', {
    get: read,
    set: write,
    enumerable: previous?.enumerable ?? false,
    configurable: true,
  })
  return () => {
    // Someone defined the property over this one: theirs stays.
    if (Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')?.get !== read) return
    if (written !== prepareStackTrace) {
      // What code wrote since stays, as a plain value.
      Object.defineProperty(Error, 'prepareStackTrace', {
        value: written,
        writable: true,
        enumerable: previous?.enumerable ?? false,
        configurable: true,
      })
    } else if (previous === undefined) Reflect.deleteProperty(Error, 'prepareStackTrace')
    else Object.defineProperty(Error, 'prepareStackTrace', previous)
  }
}

/** A file's own source map, and how a source it names becomes the frame's file. */
interface OwnMap {
  readonly map: SourceMap
  readonly source: (source: string) => string
}

/** A map entry that places its position in a source. */
type PlacedEntry = Partial<SourceMapping> & {
  readonly originalSource: string
  readonly originalLine: number
  readonly originalColumn: number
}

function isPlaced(entry: Partial<SourceMapping>): entry is PlacedEntry {
  return (
    typeof entry.originalSource === 'string' &&
    typeof entry.originalLine === 'number' &&
    typeof entry.originalColumn === 'number'
  )
}

/** The URL a map's sources resolve against: its `sourceRoot` (as a directory) on `base`, else `base`. */
function sourceRootUrl(sourceRoot: string | undefined, base: URL): URL {
  return typeof sourceRoot === 'string' && sourceRoot !== ''
    ? new URL(sourceRoot.replace(/\/?$/, '/'), base)
    : base
}

/**
 * Whether every source `record` names is `file` itself (resolved against `sourceRoot` and the
 * file's URL, so a relative name, an absolute path and a `file:` URL compare alike): the loader's
 * own maps point back at the file it read.
 */
function endsAtFile(file: string, record: SourceMapV3): boolean {
  const self = pathToFileURL(file)
  const root = sourceRootUrl(record.sourceRoot, self)
  return record.sources.every(
    (source) => source === null || source === '' || new URL(source, root).href === self.href,
  )
}

/** Node's `sourceMappingURL` comment: the last one in the file wins. */
const MAGIC_COMMENT = /\/[*/]#\s+sourceMappingURL=([^\s]+)/g

/**
 * The map the file names in its last `sourceMappingURL` comment (a `data:` URL or a URL relative
 * to the file), with its sources resolved against the map's URL as Node resolves them.
 */
function readOwnMap(file: string): OwnMap | null {
  try {
    const text = readFileSync(file, 'utf8')
    if (!text.includes('sourceMappingURL=')) return null
    let url: string | undefined
    for (const match of text.matchAll(MAGIC_COMMENT)) url = match[1]
    if (url === undefined) return null
    const fileUrl = pathToFileURL(file)
    let json: string
    let base: URL = fileUrl
    if (url.startsWith('data:')) {
      const decoded = decodeDataUrl(url)
      if (decoded === null) return null
      json = decoded.text
    } else {
      base = new URL(url, fileUrl)
      json = readFileSync(base, 'utf8')
    }
    const payload = JSON.parse(json) as Partial<SourceMapV3>
    const root = sourceRootUrl(payload.sourceRoot, base)
    const map = new SourceMap(payload as ConstructorParameters<typeof SourceMap>[0])
    return { map, source: (source) => pathOfUrl(new URL(source, root).href) }
  } catch {
    return null
  }
}

/**
 * `text` with its header, the formatter's own (what it writes for no frames), replaced by
 * `<name>: <message>` as Jest's source-map support writes it: `error.name` unless missing or
 * empty, else `Error`, and `error.message`, empty when missing. A formatter whose header is not
 * the start of `text` (one that writes something else), or a throw while reading the header,
 * leaves `text` as it is.
 */
function withNameMessageHeader(
  error: Error,
  text: unknown,
  formatted: (error: Error, frames: NodeJS.CallSite[]) => unknown,
): unknown {
  if (typeof text !== 'string') return text
  try {
    const own = formatted(error, [])
    if (typeof own !== 'string' || !text.startsWith(own)) return text
    const name: unknown = error.name
    const message: unknown = error.message
    const header = `${name === undefined || name === null || name === '' ? 'Error' : name}: ${message ?? ''}`
    return header + text.slice(own.length)
  } catch {
    return text
  }
}

/** V8's own layout, for a process with no formatter to hand the frames to. */
function defaultFormat(error: Error, sites: readonly NodeJS.CallSite[]): string {
  let header: string
  try {
    header = Error.prototype.toString.call(error)
  } catch {
    header = 'Error'
  }
  return sites.length === 0 ? header : `${header}\n    at ${sites.join('\n    at ')}`
}

/**
 * A frame as `@jest/source-map` 30.5.2's `callSiteToString` writes it (a port of
 * source-map-support 0.5.13's, which jest-runner installs: the layout Jest gives every frame that
 * has a source): V8's own, without the `async` prefix an awaiting
 * caller's frame has.
 */
function callSiteToString(site: NodeJS.CallSite): string {
  let location = ''
  if (site.isNative()) location = 'native'
  else {
    const file = site.getScriptNameOrSourceURL() || site.getFileName()
    if (!file && site.isEval()) location = `${site.getEvalOrigin() ?? ''}, `
    location += file || '<anonymous>'
    const line = site.getLineNumber()
    if (line !== null) {
      location += `:${line}`
      const column = site.getColumnNumber()
      if (column) location += `:${column}`
    }
  }
  const name = site.getFunctionName()
  const constructing = site.isConstructor()
  if (!(site.isToplevel() || constructing)) {
    const type = site.getTypeName()
    const method = site.getMethodName()
    let text = ''
    if (name) {
      if (type && !name.startsWith(type)) text += `${type}.`
      text += name
      if (method && name.indexOf(`.${method}`) !== name.length - method.length - 1) {
        text += ` [as ${method}]`
      }
    } else text += `${type}.${method || '<anonymous>'}`
    return `${text} (${location})`
  }
  if (constructing) return `new ${name || '<anonymous>'} (${location})`
  return name ? `${name} (${location})` : location
}

/**
 * An awaiting caller's frame laid out as `@jest/source-map` lays every frame with a source out:
 * no `async` prefix (V8's own writes one). Used under `mapped-name` only.
 */
function withoutAsync(site: NodeJS.CallSite): NodeJS.CallSite {
  if (!site.isAsync() || (site instanceof MappedCallSite && site.laidOut)) return site
  return new MappedCallSite(site, site.getLineNumber(), site.getColumnNumber(), null, null, true)
}

/**
 * A V8 call site at another line and column, and, when a map placed it in another source, in
 * another file. Every method answers as the site does except the position and that file, and
 * `toString` is the site's own text with those swapped, so the frame keeps V8's layout (`async`,
 * `new`, `[as m]`, the function and type names), unless it has a name or is asked to be laid out
 * as `@jest/source-map` lays a frame out (`callSiteToString`: no `async`).
 */
class MappedCallSite implements NodeJS.CallSite {
  readonly #site: NodeJS.CallSite
  readonly #line: number | null
  readonly #column: number | null
  readonly #name: string | null
  /** The file the position is in, when it is another than the site's (a map's source). */
  readonly #file: string | null
  /** Whether the frame is laid out as `@jest/source-map` does (no `async`), name or not. */
  readonly #layout: boolean

  constructor(
    site: NodeJS.CallSite,
    line: number | null,
    column: number | null,
    name: string | null = null,
    file: string | null = null,
    layout = false,
  ) {
    this.#site = site
    this.#line = line
    this.#column = column
    this.#name = name
    this.#file = file
    this.#layout = layout || name !== null
  }

  /** Whether `toString` is laid out as `callSiteToString` lays it out (a name or an async frame). */
  get laidOut(): boolean {
    return this.#layout
  }

  getLineNumber(): number | null {
    return this.#line
  }

  getColumnNumber(): number | null {
    return this.#column
  }

  toString(): string {
    if (this.#layout) return callSiteToString(this)
    const text = this.#site.toString()
    const position = `:${this.#site.getLineNumber()}:${this.#site.getColumnNumber()}`
    // A frame that changed file swaps the file with the position, so the script name goes too.
    const file =
      this.#file === null
        ? ''
        : (this.#site.getScriptNameOrSourceURL() ?? this.#site.getFileName() ?? '')
    if (this.#file !== null && file === '') return text
    const where = `${file}${position}`
    const at = text.lastIndexOf(where)
    if (at === -1) return text
    const moved = `${this.#file ?? ''}:${this.#line}:${this.#column}`
    return `${text.slice(0, at)}${moved}${text.slice(at + where.length)}`
  }

  getThis(): unknown {
    return this.#site.getThis()
  }

  getTypeName(): string | null {
    return this.#site.getTypeName()
  }

  getFunction(): ReturnType<NodeJS.CallSite['getFunction']> {
    return this.#site.getFunction()
  }

  getFunctionName(): string | null {
    return this.#name ?? this.#site.getFunctionName()
  }

  getMethodName(): string | null {
    return this.#site.getMethodName()
  }

  getFileName(): string | null {
    return this.#file ?? this.#site.getFileName()
  }

  getEnclosingLineNumber(): number | null {
    return this.#site.getEnclosingLineNumber()
  }

  getEnclosingColumnNumber(): number | null {
    return this.#site.getEnclosingColumnNumber()
  }

  getEvalOrigin(): string | undefined {
    return this.#site.getEvalOrigin()
  }

  getScriptNameOrSourceURL(): string | null {
    return this.#file ?? this.#site.getScriptNameOrSourceURL()
  }

  getScriptHash(): string {
    return this.#site.getScriptHash()
  }

  getPosition(): number {
    return this.#site.getPosition()
  }

  getPromiseIndex(): number | null {
    return this.#site.getPromiseIndex()
  }

  isToplevel(): boolean {
    return this.#site.isToplevel()
  }

  isEval(): boolean {
    return this.#site.isEval()
  }

  isNative(): boolean {
    return this.#site.isNative()
  }

  isConstructor(): boolean {
    return this.#site.isConstructor()
  }

  isAsync(): boolean {
    return this.#site.isAsync()
  }

  isPromiseAll(): boolean {
    return this.#site.isPromiseAll()
  }
}
