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
import type { EmitOptions } from '../internal/tsconfig.ts'
import { createKeyContext, type Declined, isDeclined } from './key/context.ts'
import { createImportGraph, IMPORT_SCANNER_VERSION } from './key/import-graph.ts'
import { configCwd, type KeyBase, recipeKey, rootDirOf } from './key/recipe.ts'
import { type Recognised, recognize } from './key/recognize.ts'
import { invalidTransformer, isRecord, loadRule, loadRuleSync, locationOf } from './load.ts'
import {
  createGuardProbe,
  type GuardProbe,
  planTsJestStandIn,
  readTsJestMode,
  type StandInPlan,
  type StandInRule,
} from './stand-in/index.ts'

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
   * options and `checksMockFactories`, the ignore patterns and the project config.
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

/**
 * A ts-jest rule Provino compiles itself: the compiler options its files are transformed by, and
 * the reads the file guards make. The pipeline asks for it per file, and a file a guard or Oxc
 * rejects goes back to the transformer.
 * @public
 */
export interface StandIn {
  /** The rule's compiler options, with `extends` and the inline object applied. */
  readonly emit: EmitOptions
  /** Whether JavaScript files are compiled too (`allowJs`); when off they run as written. */
  readonly allowJs: boolean
  /** Whether a script file starts with `"use strict"`. */
  readonly alwaysStrict: boolean
  /** A hash of every input the plan read; part of a file's key. */
  readonly digest: string
  /** The guards' reads across files, for `filename`. */
  probe(filename: string): GuardProbe
  /**
   * A digest of `filename`'s import closure (its text is `source`), or `null` when it can't be
   * decided. Part of the key of a file whose decorator metadata reads imported declarations.
   */
  closure(filename: string, source: string): string | null
}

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

/** A rule as the host keeps it: a transformer loaded now, or on its first miss. */
interface RuleState {
  readonly rule: SerializedTransformConfig['rules'][number]
  readonly pattern: RegExp
  readonly path: string
  readonly checksMockFactories: boolean
  /** Set for a transformer the host has a recipe for; its keys are made without loading. */
  readonly recognised: Recognised | null
  transformer: JestTransformer | null
  /** `undefined` until first asked, and again after `forget`. */
  base: KeyBase | Declined | undefined
  /** Whether Provino runs the rule's files itself; `undefined` until planned, and after `forget`. */
  plan: StandInPlan | undefined
  /** The stand-in handed to the pipeline, made from `plan`. */
  standIn: StandIn | null | undefined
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
  const ctx = createKeyContext()
  const importStore =
    typeof options.cacheDir === 'string'
      ? createImportStore(options.cacheDir, IMPORT_SCANNER_VERSION)
      : null
  const wrap = options.wrapLoad ?? (<T>(load: () => T): T => load())
  const stats = options.stats
  const rules: RuleState[] = await Promise.all(
    config.rules.map(async (rule): Promise<RuleState> => {
      const path = locationOf(rule.transformer.module)
      const recognised = recognize(path, ctx)
      // What the transformer's constructor sets as it loads, set now so a lazy load can't be seen.
      for (const [name, value] of Object.entries(recognised?.recipe.loadEffects?.env ?? {})) {
        process.env[name] = value
      }
      let transformer: JestTransformer | null = null
      if (recognised === null) {
        transformer = await loadRule(rule)
        if (stats !== undefined) stats.loads++
      }
      return {
        rule,
        pattern: new RegExp(rule.pattern),
        path,
        checksMockFactories: rule.checksMockFactories === true,
        recognised,
        transformer,
        base: undefined,
        plan: undefined,
        standIn: undefined,
      }
    }),
  )
  const ignore = ignoreRegExp(config.ignorePatterns)
  const configString = stableJson(config.config)

  /**
   * Whether Provino runs a recognised ts-jest rule's files itself, decided once per rule (and again
   * after `forget`: the tsconfig may have changed). The project's choice is read from the nearest
   * package.json above its `rootDir`; one that can't be read keeps ts-jest.
   */
  function planOf(rule: RuleState): StandInPlan {
    if (rule.plan === undefined) {
      const { recognised } = rule
      if (recognised === null || recognised.recipe.name !== 'ts-jest') {
        rule.plan = { kind: 'keep', reason: 'not ts-jest' }
      } else {
        const rootDir = rootDirOf(config.config, configCwd(config.config, ctx))
        const mode = readTsJestMode(rootDir, ctx.readText)
        rule.plan = planTsJestStandIn(
          {
            rule: rule.rule,
            config: config.config,
            pkg: recognised.pkg,
            mode: mode.ok ? mode.mode : 'run',
          },
          ctx,
        )
      }
    }
    return rule.plan
  }

  function standInPart(rule: RuleState): string[] {
    const plan = planOf(rule)
    return plan.kind === 'stand-in' ? ['stand-in', plan.digest] : ['hosted', plan.reason]
  }

  function makeStandIn(plan: StandInRule): StandIn {
    let graph: ReturnType<typeof createImportGraph> | null = null
    return {
      emit: plan.emit,
      allowJs: plan.allowJs,
      alwaysStrict: plan.alwaysStrict,
      digest: plan.digest,
      probe: (filename) => createGuardProbe(ctx, filename),
      closure(filename, source) {
        graph ??= createImportGraph({ ctx, store: importStore, tsconfig: plan.tsconfig })
        const digest = graph.digest(filename, source)
        return isDeclined(digest) ? null : digest
      },
    }
  }

  function standInFor(filename: string): StandIn | null {
    const found = match(filename)
    if (found === null) return null
    const { rule } = found
    const plan = planOf(rule)
    if (plan.kind !== 'stand-in') return null
    // transformer L226-242: a hooks file is something ts-jest runs on each file.
    const hooks = ctx.env.TS_JEST_HOOKS
    if (hooks !== undefined && hooks !== '') return null
    // transformer L170-180: a matching file is returned as a module exporting its text.
    for (const pattern of plan.keep) if (new RegExp(pattern).test(found.filename)) return null
    rule.standIn ??= makeStandIn(plan)
    return rule.standIn
  }
  const cacheFS = new Map<string, string>()
  const fingerprint = hashParts([
    stableJson({
      rules: rules.map((rule) => [
        rule.pattern.source,
        rule.path,
        rule.rule.options,
        rule.checksMockFactories,
        standInPart(rule),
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
      const real = ctx.realpath(filename)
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
      transformerConfig: rule.rule.options,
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
  function loadedOf(rule: RuleState): JestTransformer {
    if (rule.transformer === null) {
      rule.transformer = wrap(() => loadRuleSync(rule.rule))
      if (stats !== undefined) stats.loads++
    }
    return rule.transformer
  }

  /**
   * Provino's own key for a recognised transformer, or `null` when the transformer isn't one (or an
   * input can't be decided: the transformer is then asked, as for any other).
   */
  function ownKey(rule: RuleState, request: TransformRequest): string | null {
    const { recognised } = rule
    if (recognised === null) return null
    rule.base ??= recognised.recipe.base(
      {
        rule: rule.rule,
        config: config.config,
        configString,
        modulePath: rule.path,
        pkg: recognised.pkg,
        importStore,
      },
      ctx,
    )
    if (isDeclined(rule.base)) return null
    const key = recipeKey(recognised.recipe, rule.base, request, ctx)
    return isDeclined(key) ? null : key
  }

  function finish(
    rule: RuleState,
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
    cacheKey,
    cacheKeyAsync,
    standInFor,
    forget() {
      ctx.forget()
      matches.clear()
      cacheFS.clear()
      for (const rule of rules) {
        rule.base = undefined
        rule.plan = undefined
        rule.standIn = undefined
      }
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
