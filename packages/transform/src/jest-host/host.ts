// T3.8: the Jest transformer host. It takes the transformers a project names (Jest's `transform`
// entries) and calls them as `@jest/transform`'s ScriptTransformer does (jest-transform 30.5,
// `ScriptTransformer.ts`): the first rule whose pattern matches the file picks the transformer,
// `transformIgnorePatterns` (joined with `|`) opts a file out, `getCacheKey(Async)` and
// `process(Async)` get the same options, and the result is `{ code, map }`. A transformer a recipe
// knows (`key/`) is required at the first file that misses, with `require`, so its factory must be
// synchronous; any other is imported when the host is made, and its `getCacheKey` is asked.
import type {
  JestRawSourceMap,
  JestTransformedSource,
  JestTransformer,
  SerializedTransformConfig,
  SourceMapV3,
  TransformRequest,
} from '@provino/types'
import { TransformError } from '../errors.ts'
import { toSourceMapV3 } from '../internal/maps.ts'
import { createKeyer, type KeyedRule, type Keyer } from './keyer.ts'
import { invalidTransformer, isRecord, loadRuleDetailed, loadRuleSync } from './load.ts'
import type { StandIn } from './stand-in/index.ts'

/**
 * What a hosted transformer produced for one file.
 * @public
 */
export interface HostedSource {
  readonly code: string
  /** The map the transformer gave, or the one inlined in its code; `null` for neither. */
  readonly map: SourceMapV3 | null
  /**
   * The key the host gave this file, or `null` when there is none (the key is then the content).
   * For a transformer the host knows (ts-jest, babel-jest, @swc/jest, esbuild-jest) it is Provino's
   * own, computed without loading the transformer; for any other it is the transformer's own
   * `getCacheKey` result. The cache's key takes it: it covers what the transformer's output depends
   * on besides the file's text.
   */
  readonly transformerCacheKey: string | null
  /**
   * The transformer's `canInstrument`: it instruments its own output when given `instrument: true`
   * (babel-jest does, with `babel-plugin-istanbul`), so the pipeline's instrumenter does not run.
   */
  readonly canInstrument: boolean
  /**
   * The rule's `checksMockFactories`, carried but read by nothing: the output runs as written, so
   * the pipeline's hoister never checks its factories.
   */
  readonly checksMockFactories: boolean
}

/**
 * The project's user transformers: a recognised one is loaded at the first file that misses, any
 * other when the host was made.
 * @public
 */
export interface JestHost {
  /** Whether a rule matches `filename` and no ignore pattern does: the file goes to a transformer. */
  handles(filename: string): boolean
  /**
   * Jest's sync `transformSource`: `process`; a transformer with only `processAsync` throws.
   * `cacheKey` is the result of `cacheKey(request)`, which the caller asks for first (the pipeline
   * does, before it looks an entry up), so `getCacheKey` runs once per file.
   */
  transform(request: TransformRequest, cacheKey: string | null): HostedSource
  /** Jest's `transformSourceAsync`: `processAsync` when there is one, else `process`. */
  transformAsync(request: TransformRequest, cacheKey: string | null): Promise<HostedSource>
  /**
   * The cache key for `request`, or `null` (the transformer has no `getCacheKey` and the content
   * is the key). A transformer the host knows is not loaded to make it; any other is loaded and
   * asked.
   */
  cacheKey(request: TransformRequest): string | null
  /** The same through `getCacheKeyAsync` when a transformer that is asked has it. */
  cacheKeyAsync(request: TransformRequest): Promise<string | null>
  /**
   * How `filename` can be made without its transformer, or `null` when the transformer must run:
   * the file's rule is a ts-jest rule Provino runs itself (see `StandIn`), and nothing keeps this
   * file with ts-jest (the project's choice, a `stringifyContentPathRegex` match, a hooks file).
   */
  standInFor?(filename: string): StandIn | null
  /**
   * A hash of everything about the setup besides a file: each rule's pattern, transformer path,
   * options and `checksMockFactories`, the stand-in plan of each ts-jest rule (or why it is kept),
   * the ignore patterns and the project config.
   */
  readonly fingerprint: string
  /** `SerializedTransformConfig.hoistedMarkers`. */
  readonly hoistedMarkers: readonly string[]
  /**
   * Drops everything the host remembers about files (their contents, the configs it read, each
   * file's import closure, which rule takes which file), not only the named `paths`: the host
   * can't tell which of its memos a changed file reaches. Watch mode calls it before the next run.
   */
  forget(paths: readonly string[]): void
}

export type { StandIn }

/**
 * What a host did, for the caller that passed one in `CreateJestHostOptions.stats`.
 * @public
 */
export interface HostStats {
  /** Transformers loaded so far: every unknown one at creation, the others at their first miss. */
  loads: number
}

/**
 * Options of `createJestHost`.
 * @public
 */
export interface CreateJestHostOptions {
  /**
   * Runs the synchronous load of a transformer the host makes at its first miss. A caller that
   * keeps state a load writes (what a transformer sets on `Error`) puts it back around the call.
   */
  readonly wrapLoad?: <T>(load: () => T) => T
  /** The transform cache's directory, where import lists are kept; none, nothing is kept. */
  readonly cacheDir?: string | false
  /** Counts what the host does, for a caller that wants to know (a test). */
  readonly stats?: HostStats
}

const INLINE_MAP = /\/\/[#@] sourceMappingURL=data:application\/json[^,]*?(;base64)?,([^\s'"]+)\s*$/

/** The map a transformer inlined at the end of its code (Jest reads it with `convert-source-map`). */
function inlineMap(code: string): SourceMapV3 | null {
  const found = INLINE_MAP.exec(code)
  if (found === null) return null
  try {
    const text =
      found[1] === undefined
        ? decodeURIComponent(found[2] ?? '')
        : Buffer.from(found[2] ?? '', 'base64').toString('utf8')
    return mapFrom(JSON.parse(text))
  } catch {
    return null
  }
}

function mapFrom(value: unknown): SourceMapV3 | null {
  if (!isRecord(value) || !Array.isArray(value.sources) || typeof value.mappings !== 'string') {
    return null
  }
  const raw: JestRawSourceMap = {
    version: 3,
    sources: value.sources as string[],
    names: Array.isArray(value.names) ? (value.names as string[]) : [],
    mappings: value.mappings,
    ...(typeof value.file === 'string' ? { file: value.file } : {}),
    ...(typeof value.sourceRoot === 'string' ? { sourceRoot: value.sourceRoot } : {}),
    ...(Array.isArray(value.sourcesContent)
      ? { sourcesContent: value.sourcesContent as (string | null)[] }
      : {}),
  }
  return toSourceMapV3(raw)
}

/** A transformer's `map` (an object, or its JSON text), else the one in the code. */
function mapOf(processed: JestTransformedSource): SourceMapV3 | null {
  const { map } = processed
  if (map !== null && map !== undefined && map !== '') {
    if (typeof map === 'string') {
      try {
        return mapFrom(JSON.parse(map))
      } catch {
        return null
      }
    }
    return mapFrom(map)
  }
  return inlineMap(processed.code)
}

function invalidReturn(path: string): TransformError {
  return new TransformError(
    'TRANSFORM_TRANSFORMER_INVALID',
    `Jest: a transform's \`process\` must return a string, or an object with a \`code\` key containing a string. Check the transformer at \`${path}\`.`,
  )
}

/** What the host and the service share about a host made over a keyer. @internal */
export interface AssembledHost {
  readonly host: JestHost
  /** The rule index that takes `filename`, or `null`. */
  ruleIndexOf(filename: string): number | null
}

/**
 * The host over `keyer`, with the transformers in `loaded` (by rule index). A rule with none is
 * loaded, synchronously, at its first call (`wrapLoad` around the load), as a recognised
 * transformer is.
 * @internal
 */
export function assembleJestHost(
  keyer: Keyer,
  loaded: Map<number, JestTransformer>,
  options: Pick<CreateJestHostOptions, 'wrapLoad' | 'stats'> = {},
): AssembledHost {
  const wrap = options.wrapLoad ?? (<T>(load: () => T): T => load())
  const stats = options.stats

  function pick(request: TransformRequest): { rule: KeyedRule; filename: string } {
    const found = keyer.match(request.filename)
    if (found === null) {
      throw new TransformError(
        'TRANSFORM_UNSUPPORTED_FILE',
        `no Jest transformer handles ${request.filename}`,
      )
    }
    return found
  }

  /** The transformer of `rule`, loaded now when it hasn't been (a recognised one's first miss). */
  function loadedOf(rule: KeyedRule): JestTransformer {
    let transformer = loaded.get(rule.index)
    if (transformer === undefined) {
      transformer = wrap(() => loadRuleSync(rule.rule))
      loaded.set(rule.index, transformer)
      if (stats !== undefined) stats.loads++
    }
    return transformer
  }

  function finish(
    rule: KeyedRule,
    transformer: JestTransformer,
    processed: unknown,
    transformerCacheKey: string | null,
  ): HostedSource {
    if (!isRecord(processed) || typeof processed.code !== 'string') {
      throw invalidReturn(rule.path)
    }
    const source = processed as unknown as JestTransformedSource
    return {
      code: source.code,
      map: mapOf(source),
      transformerCacheKey,
      canInstrument: transformer.canInstrument === true,
      checksMockFactories: rule.checksMockFactories,
    }
  }

  function cacheKey(request: TransformRequest): string | null {
    const { rule, filename } = pick(request)
    const own = keyer.ownKey(rule, request)
    if (own !== null) return own
    const transformer = loadedOf(rule)
    if (typeof transformer.getCacheKey !== 'function') return null
    return transformer.getCacheKey(
      request.source,
      filename,
      keyer.optionsFor(rule, request.instrument),
    )
  }

  async function cacheKeyAsync(request: TransformRequest): Promise<string | null> {
    const { rule, filename } = pick(request)
    const own = keyer.ownKey(rule, request)
    if (own !== null) return own
    const transformer = loadedOf(rule)
    const get = transformer.getCacheKeyAsync ?? transformer.getCacheKey
    if (typeof get !== 'function') return null
    return await get(request.source, filename, keyer.optionsFor(rule, request.instrument))
  }

  const host: JestHost = {
    handles: (filename) => keyer.match(filename) !== null,
    fingerprint: keyer.fingerprint,
    hoistedMarkers: keyer.hoistedMarkers,
    cacheKey,
    cacheKeyAsync,
    standInFor: (filename) => keyer.standInFor(filename),
    forget() {
      keyer.forget()
    },
    transform(request, knownKey) {
      const { rule, filename } = pick(request)
      const transformer = loadedOf(rule)
      if (typeof transformer.process !== 'function') {
        throw new TransformError(
          'TRANSFORM_TRANSFORMER_INVALID',
          `Jest: the transformer at \`${rule.path}\` has only \`processAsync\`, and ${request.filename} is loaded synchronously. Provino loads a CommonJS file with \`require\`, which cannot wait for it.`,
        )
      }
      const processOptions = keyer.optionsFor(rule, request.instrument)
      return finish(
        rule,
        transformer,
        transformer.process(request.source, filename, processOptions),
        knownKey,
      )
    },
    async transformAsync(request, knownKey) {
      const { rule, filename } = pick(request)
      const transformer = loadedOf(rule)
      const process = transformer.processAsync ?? transformer.process
      if (typeof process !== 'function') throw invalidTransformer(rule.path)
      const processOptions = keyer.optionsFor(rule, request.instrument)
      return finish(
        rule,
        transformer,
        await process(request.source, filename, processOptions),
        knownKey,
      )
    },
  }
  return { host, ruleIndexOf: (filename) => keyer.match(filename)?.rule.index ?? null }
}

/** The result of loading each rule's transformer when a host is made, in rule order. @internal */
export type RuleLoad =
  | { readonly ok: true; readonly async?: true }
  | { readonly ok: false; readonly error: TransformError }

/**
 * Imports every unknown rule's transformer (a recognised one loads at its first miss) and reports
 * each load, without rejecting. @internal
 */
export async function loadUnknownRules(
  keyer: Keyer,
  loaded: Map<number, JestTransformer>,
  stats?: HostStats,
): Promise<RuleLoad[]> {
  return await Promise.all(
    keyer.rules.map(async (rule): Promise<RuleLoad> => {
      if (rule.recognised !== null) return { ok: true }
      try {
        const made = await loadRuleDetailed(rule.rule)
        loaded.set(rule.index, made.transformer)
        if (stats !== undefined) stats.loads++
        return made.needsAsync ? { ok: true, async: true } : { ok: true }
      } catch (error) {
        return {
          ok: false,
          error:
            error instanceof TransformError
              ? error
              : new TransformError('TRANSFORM_TRANSFORMER_LOAD_FAILED', String(error), {
                  cause: error,
                }),
        }
      }
    }),
  )
}

/**
 * Makes the host for `config.rules`, in the worker. A transformer the host knows how to key
 * (ts-jest, babel-jest, @swc/jest and esbuild-jest, in the release lines whose source was read) is
 * not loaded here: its cache key is made from the inputs its output depends on, and it is required,
 * from its own path, at the first file that misses, so its `createTransformer` must be synchronous.
 * Any other transformer is imported now, from its own path (its factory may be async), and its
 * `getCacheKey` is called, as Jest does. `createTransformer` runs once per rule with the rule's
 * options.
 * @public
 */
export async function createJestHost(
  config: SerializedTransformConfig,
  options: CreateJestHostOptions = {},
): Promise<JestHost> {
  const keyer = createKeyer(config, { cacheDir: options.cacheDir })
  keyer.replayLoadEffects()
  const loaded = new Map<number, JestTransformer>()
  const loads = await loadUnknownRules(keyer, loaded, options.stats)
  for (const load of loads) if (!load.ok) throw load.error
  return assembleJestHost(keyer, loaded, options).host
}
