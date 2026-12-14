// T3.8: the Jest transformer host. It loads the transformers a project names (Jest's `transform`
// entries) and calls them as `@jest/transform`'s ScriptTransformer does (jest-transform 30.5,
// `ScriptTransformer.ts`): the first rule whose pattern matches the file picks the transformer,
// `transformIgnorePatterns` (joined with `|`) opts a file out, `getCacheKey(Async)` and
// `process(Async)` get the same options, and the result is `{ code, map }`.
import { realpathSync } from 'node:fs'
import type {
  JestRawSourceMap,
  JestTransformedSource,
  JestTransformOptions,
  SerializedTransformConfig,
  SourceMapV3,
  TransformRequest,
} from '@provino/types'
import { hashParts, stableJson } from '../cache/fingerprint.ts'
import { createImportStore } from '../cache/import-store.ts'
import { TransformError } from '../errors.ts'
import { ignoreRegExp } from '../ignore-patterns.ts'
import { toSourceMapV3 } from '../internal/maps.ts'
import { createKeyContext, isDeclined, type KeyContext, type PackageRef } from './key/context.ts'
import { IMPORT_SCANNER_VERSION } from './key/import-graph.ts'
import { type KeyBase, recipeKey, type TransformerRecipe } from './key/recipe.ts'
import { recognize } from './key/recognize.ts'
import {
  invalidTransformer,
  isRecord,
  type LoadedRule,
  loadRule,
  loadRuleSync,
  locationOf,
} from './load.ts'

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
 * The project's user transformers, loaded.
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
   * A hash of everything about the setup besides a file: each rule's pattern, transformer path,
   * options and `checksMockFactories`, the ignore patterns and the project config.
   */
  readonly fingerprint: string
  /** `SerializedTransformConfig.hoistedMarkers`. */
  readonly hoistedMarkers: readonly string[]
  /** What the host has done, for tests: how many transformers it has loaded. */
  readonly stats: HostStats
  /**
   * Drops what the host remembers about files (their contents, the configs it read, each file's
   * import closure), after `paths` changed. Watch mode calls it before the next run.
   */
  forget?(paths: readonly string[]): void
}

/**
 * What a host did.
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
  /** The reads a key makes. The process's own by default. */
  readonly keyContext?: KeyContext
}

/** A rule as the host keeps it: a transformer loaded now, or on its first miss. */
interface RuleState {
  readonly rule: SerializedTransformConfig['rules'][number]
  readonly pattern: RegExp
  readonly path: string
  readonly options: LoadedRule['options']
  readonly checksMockFactories: boolean
  /** Set for a transformer the host has a recipe for; its keys are made without loading. */
  readonly recipe: TransformerRecipe | null
  readonly pkg: PackageRef | null
  transformer: LoadedRule['transformer'] | null
  /** `undefined` until first asked, and again after `forget`. */
  base: KeyBase | { readonly declined: string } | undefined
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

function realpathOf(filename: string): string {
  try {
    return realpathSync(filename)
  } catch {
    return filename
  }
}

function invalidReturn(path: string): TransformError {
  return new TransformError(
    'TRANSFORM_TRANSFORMER_INVALID',
    `Jest: a transform's \`process\` must return a string, or an object with a \`code\` key containing a string. Check the transformer at \`${path}\`.`,
  )
}

/**
 * Makes the host for `config.rules`, in the worker. A transformer the host knows how to key
 * (ts-jest, babel-jest, @swc/jest and esbuild-jest, in the release lines whose source was read) is
 * not loaded here: its cache key is made from the inputs its output depends on, and it is loaded,
 * from its own path, at the first file that misses. Any other transformer is loaded now, from its
 * own path, and its `getCacheKey` is called, as Jest does. `createTransformer` runs once per rule
 * with the rule's options.
 * @public
 */
export async function createJestHost(
  config: SerializedTransformConfig,
  options: CreateJestHostOptions = {},
): Promise<JestHost> {
  const ctx = options.keyContext ?? createKeyContext()
  const importStore =
    typeof options.cacheDir === 'string'
      ? createImportStore(options.cacheDir, IMPORT_SCANNER_VERSION)
      : null
  const wrap = options.wrapLoad ?? (<T>(load: () => T): T => load())
  const stats: HostStats = { loads: 0 }
  const rules: RuleState[] = await Promise.all(
    config.rules.map(async (rule): Promise<RuleState> => {
      const path = locationOf(rule.transformer.module)
      const found = recognize(path, ctx)
      const common = {
        rule,
        pattern: new RegExp(rule.pattern),
        path,
        options: rule.options,
        checksMockFactories: rule.checksMockFactories === true,
      }
      if (found !== null) {
        // What the transformer's constructor sets as it loads, set now so a lazy load can't be seen.
        for (const [name, value] of Object.entries(found.recipe.loadEffects?.env ?? {})) {
          process.env[name] = value
        }
        return {
          ...common,
          recipe: found.recipe,
          pkg: found.pkg,
          transformer: null,
          base: undefined,
        }
      }
      const loaded = await loadRule(rule)
      stats.loads++
      return {
        ...common,
        recipe: null,
        pkg: null,
        transformer: loaded.transformer,
        base: undefined,
      }
    }),
  )
  const ignore = ignoreRegExp(config.ignorePatterns)
  const configString = stableJson(config.config)
  const cacheFS = new Map<string, string>()
  const fingerprint = hashParts([
    stableJson({
      rules: rules.map((rule) => [
        rule.pattern.source,
        rule.path,
        rule.options,
        rule.checksMockFactories,
      ]),
      ignore: config.ignorePatterns,
      config: configString,
      hoistedMarkers: config.hoistedMarkers,
    }),
  ])

  /**
   * The rule that takes `filename` and its real path, or `null` when none does or an ignore
   * pattern matches. Resolving the real path and testing the patterns costs a system call and a
   * scan of every rule, and `handles`, `cacheKey` and `transform` each ask about the same file.
   */
  const matches = new Map<string, { rule: RuleState; filename: string } | null>()
  function match(filename: string): { rule: RuleState; filename: string } | null {
    let found = matches.get(filename)
    if (found === undefined) {
      const real = realpathOf(filename)
      const rule = ignore?.test(real) === true ? undefined : rules.find((r) => r.pattern.test(real))
      found = rule === undefined ? null : { rule, filename: real }
      matches.set(filename, found)
    }
    return found
  }

  function handles(filename: string): boolean {
    return match(filename) !== null
  }

  // Jest's CommonJS path: nothing ESM-only is offered to a transformer (jest-runtime L82-L85).
  function optionsFor(rule: RuleState, instrument: boolean): JestTransformOptions {
    return {
      cacheFS,
      config: config.config as unknown as JestTransformOptions['config'],
      configString,
      transformerConfig: rule.options,
      instrument,
      supportsDynamicImport: false,
      supportsExportNamespaceFrom: false,
      supportsStaticESM: false,
      supportsTopLevelAwait: false,
    }
  }

  function pick(request: TransformRequest): { rule: RuleState; filename: string } {
    const found = match(request.filename)
    if (found === null) {
      throw new TransformError(
        'TRANSFORM_UNSUPPORTED_FILE',
        `no Jest transformer handles ${request.filename}`,
      )
    }
    return found
  }

  /** The transformer of `rule`, loaded now when it hasn't been (a recognised one's first miss). */
  function loadedOf(rule: RuleState): LoadedRule['transformer'] {
    if (rule.transformer === null) {
      const loaded = wrap(() => loadRuleSync(rule.rule))
      stats.loads++
      rule.transformer = loaded.transformer
    }
    return rule.transformer
  }

  /**
   * Provino's own key for a recognised transformer, or `null` when the transformer isn't one (or an
   * input can't be decided: the transformer is then asked, as for any other).
   */
  function ownKey(rule: RuleState, request: TransformRequest): string | null {
    if (rule.recipe === null || rule.pkg === null) return null
    rule.base ??= rule.recipe.base(
      {
        rule: rule.rule,
        config: config.config,
        configString,
        modulePath: rule.path,
        pkg: rule.pkg,
        importStore,
      },
      ctx,
    )
    if (isDeclined(rule.base)) return null
    const key = recipeKey(rule.recipe, rule.base, request, ctx)
    return isDeclined(key) ? null : key
  }

  function finish(
    rule: RuleState,
    transformer: LoadedRule['transformer'],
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
    const own = ownKey(rule, request)
    if (own !== null) return own
    const transformer = loadedOf(rule)
    if (typeof transformer.getCacheKey !== 'function') return null
    return transformer.getCacheKey(request.source, filename, optionsFor(rule, request.instrument))
  }

  async function cacheKeyAsync(request: TransformRequest): Promise<string | null> {
    const { rule, filename } = pick(request)
    const own = ownKey(rule, request)
    if (own !== null) return own
    const transformer = loadedOf(rule)
    const get = transformer.getCacheKeyAsync ?? transformer.getCacheKey
    if (typeof get !== 'function') return null
    return await get(request.source, filename, optionsFor(rule, request.instrument))
  }

  return {
    handles,
    fingerprint,
    hoistedMarkers: config.hoistedMarkers,
    stats,
    cacheKey,
    cacheKeyAsync,
    forget() {
      ctx.forget()
      matches.clear()
      cacheFS.clear()
      for (const rule of rules) rule.base = undefined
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
      const options = optionsFor(rule, request.instrument)
      return finish(
        rule,
        transformer,
        transformer.process(request.source, filename, options),
        knownKey,
      )
    },
    async transformAsync(request, knownKey) {
      const { rule, filename } = pick(request)
      const transformer = loadedOf(rule)
      const process = transformer.processAsync ?? transformer.process
      if (typeof process !== 'function') throw invalidTransformer(rule.path)
      const options = optionsFor(rule, request.instrument)
      return finish(rule, transformer, await process(request.source, filename, options), knownKey)
    },
  }
}
