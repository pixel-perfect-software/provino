// T3.5: the per-file pipeline (Track 3 R1). Route by extension, TS/JSX through
// `oxc-transform.transformSync` with tsconfig-derived options, the hoist hook point, map
// composition, then the record's import facts from one oxc-parser parse. Sync only: the async oxc
// API would use libuv threads inside our own worker pool.
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  CoverageInstrumenter,
  HoistPolicy,
  Pipeline,
  SourceMapV3,
  StaticMockCall,
  TransformDiagnostic,
  TransformRecord,
  TransformRequest,
} from '@provino/types'
import { rawTransferSupported } from 'oxc-parser'
import { type JsxOptions, type OxcError, type TransformOptions, transformSync } from 'oxc-transform'
import { blankTypeScript } from './blank.ts'
import { ownCodeIdentity } from './cache/code-identity.ts'
import { hashParts, pipelineFingerprint, stableJson } from './cache/fingerprint.ts'
import { createTransformCache } from './cache/store.ts'
import { TransformError } from './errors.ts'
import { inlineHelpers } from './helpers/inline.ts'
import { hoistMocks } from './hoist/index.ts'
import { formatOf, moduleFacts } from './internal/imports.ts'
import { composeMaps, toSourceMapV3 } from './internal/maps.ts'
import { dependencyVersionOf, versionAt } from './internal/package-version.ts'
import { parseSync } from './internal/parse-sync.ts'
import { positionOf } from './internal/position.ts'
import {
  createTsconfigFinder,
  type EmitOptions,
  type LoadedConfig,
  loadEmitOptions,
} from './internal/tsconfig.ts'
import type { HostedSource, JestHost, StandIn } from './jest-host/index.ts'
import {
  standInDefinesFields,
  standInGuards,
  standInOxcOptions,
} from './jest-host/stand-in/index.ts'
import { usesModuleRunnerForm } from './module-runner.ts'
import { rewriteModule } from './runner/apply.ts'

/**
 * JSX settings that override the tsconfig's.
 * @public
 */
export interface PipelineJsxOptions {
  readonly runtime: 'automatic' | 'classic'
  readonly importSource?: string
  /** Default `true`: tests get `jsxDEV` with file, line and column. */
  readonly development?: boolean
}

/**
 * Options for `createPipeline`. Later tasks add the Vite plugin host (T3.9), barrel trimming
 * (T3.11) and the decorator fallback (T3.10).
 * @public
 */
export interface PipelineOptions {
  readonly root: string
  /**
   * How TypeScript is stripped. `oxc`: Oxc's transform, with a source map; a `.ts`, `.mts` or
   * `.cts` file requested with `instrument: true` is stripped in place instead (D116). `blank`:
   * every such file is stripped in place: type syntax becomes spaces, so every token keeps its
   * offset and there is no map; a file with syntax that has runtime meaning (an enum, a namespace
   * with values, a parameter property, `import x =`, `export =`, a decorator under
   * `experimentalDecorators`, a class field under `useDefineForClassFields: false`) or a parse
   * error, and every file when `define` is set, takes Oxc's transform. `node-strip` is T3.10.
   */
  readonly typescript: 'oxc' | 'blank' | 'node-strip' | 'off'
  /** `auto`: the nearest tsconfig.json; a path: that file; `false`: none. */
  readonly tsconfig: 'auto' | false | string
  readonly jsx?: PipelineJsxOptions
  /** Global replacements (`process.env.NODE_ENV` → `"test"`). */
  readonly define?: Readonly<Record<string, string>>
  /** The dialect's hoist policy, or `null` to skip hoisting. */
  readonly hoist: HoistPolicy | null
  /**
   * The transform cache (T3.6): a record is read from `dir` before any work and written after it.
   * `false`: none (`--no-cache`).
   */
  readonly cache: false | { readonly dir: string }
  /**
   * `transformCodeIdentity()`, when the caller already has it: the pipeline otherwise hashes this
   * package's code itself, once per process.
   */
  readonly codeIdentity?: string
  /**
   * The project's user transformers (T3.8, `createJestHost`). A file one of its rules matches goes
   * through the transformer instead of Oxc; every other file takes the Oxc path.
   */
  readonly transformers?: JestHost
  /**
   * Also make each ES module's module-runner form (`TransformRecord.runner`) and keep it in the
   * cache, so a warm run skips that step. The loader sets it; the strip-only benches don't.
   */
  readonly runnerForm?: boolean
  /**
   * Instruments a file that is requested with `instrument: true` (Istanbul coverage, B23b, U6): after
   * TypeScript is stripped (or after the project's transformer, unless it reported `canInstrument`
   * and was given `instrument: true`), before the hoister and the module-runner rewrite, with the
   * input map the earlier steps composed. Its `name` is part of the cache fingerprint. Without one,
   * a request with `instrument: true` is `TRANSFORM_OPTION_UNSUPPORTED` (on a transformer's file
   * too, unless the transformer reports `canInstrument`). A file the instrumenter can't read gets
   * a `COVERAGE_INSTRUMENT_FAILED` error diagnostic and its code unchanged.
   */
  readonly instrumenter?: CoverageInstrumenter
}

/**
 * The signature of `createPipeline`.
 * @public
 */
export type CreatePipeline = (options: PipelineOptions) => Pipeline

type Lang = 'js' | 'jsx' | 'ts' | 'tsx' | 'dts'
type SourceType = 'module' | 'commonjs' | 'unambiguous'

interface Route {
  readonly lang: Lang
  readonly sourceType: SourceType
}

/**
 * Whether the pipeline routes `filename` by its extension as it is (TypeScript, JSX or JavaScript):
 * the loader names a module a host made from any other file (`.vue`) as JavaScript.
 * @public
 */
export function isPipelineFile(filename: string): boolean {
  return route(filename) !== null
}

function route(filename: string): Route | null {
  if (/\.d\.[cm]?ts$/.test(filename)) return { lang: 'dts', sourceType: 'module' }
  const ext = /\.[cm]?[jt]sx?$/.exec(filename)?.[0]
  switch (ext) {
    case '.ts':
    case '.mts':
      return { lang: 'ts', sourceType: 'module' }
    case '.cts':
      return { lang: 'ts', sourceType: 'commonjs' }
    case '.tsx':
      return { lang: 'tsx', sourceType: 'module' }
    case '.jsx':
      return { lang: 'jsx', sourceType: 'module' }
    case '.js':
      return { lang: 'js', sourceType: 'unambiguous' }
    case '.mjs':
      return { lang: 'js', sourceType: 'module' }
    case '.cjs':
      return { lang: 'js', sourceType: 'commonjs' }
    default:
      return null
  }
}

function ownVersion(): string {
  return versionAt(fileURLToPath(new URL('../package.json', import.meta.url)))
}

const PRE_ES2022 = /^es(?:3|5|201[5-9]|202[01])$/i

/** TypeScript's `useDefineForClassFields`: its default follows `target` (TS 6+ defaults to the latest). */
function useDefineForClassFields(emit: EmitOptions): boolean {
  if (emit.useDefineForClassFields !== undefined) return emit.useDefineForClassFields
  return emit.target === undefined || !PRE_ES2022.test(emit.target)
}

function jsxOptions(emit: EmitOptions, override: PipelineJsxOptions | undefined): JsxOptions {
  if (override !== undefined) {
    return {
      runtime: override.runtime,
      development: override.development ?? true,
      ...(override.importSource === undefined ? {} : { importSource: override.importSource }),
    }
  }
  if (emit.jsx?.toLowerCase() === 'react') {
    return {
      runtime: 'classic',
      development: true,
      ...(emit.jsxFactory === undefined ? {} : { pragma: emit.jsxFactory }),
      ...(emit.jsxFragmentFactory === undefined ? {} : { pragmaFrag: emit.jsxFragmentFactory }),
    }
  }
  return {
    runtime: 'automatic',
    development: true,
    ...(emit.jsxImportSource === undefined ? {} : { importSource: emit.jsxImportSource }),
  }
}

function diagnostic(source: string, error: OxcError): TransformDiagnostic {
  const label = error.labels[0]
  return {
    severity: String(error.severity) === 'Error' ? 'error' : 'warning',
    code: 'PARSE_ERROR',
    message: error.message,
    ...(label === undefined ? {} : { loc: positionOf(source, label.start) }),
    ...(error.codeframe === null ? {} : { codeFrame: error.codeframe }),
  }
}

/**
 * A hash of this package's own code, computed once per process. It is part of every cache entry's
 * key, so a coordinator computes it and passes it on (`PipelineOptions.codeIdentity`) rather than
 * having every worker read the package again.
 * @public
 */
export function transformCodeIdentity(): string {
  return ownCodeIdentity(new URL('./', import.meta.url))
}

/**
 * Creates the transform pipeline.
 * @public
 */
export const createPipeline: CreatePipeline = (options) => {
  if (options.typescript !== 'oxc' && options.typescript !== 'blank') {
    throw new TransformError(
      'TRANSFORM_OPTION_UNSUPPORTED',
      `typescript: '${options.typescript}' is not supported yet (only 'oxc' and 'blank').`,
    )
  }
  const findTsconfig = createTsconfigFinder()
  const configs = new Map<string, LoadedConfig>()
  const NO_CONFIG: LoadedConfig = { emit: {}, missing: [] }

  function configFor(filename: string): LoadedConfig {
    const mode = options.tsconfig
    if (mode === false) return NO_CONFIG
    const path = mode === 'auto' ? findTsconfig(dirname(filename)) : mode
    if (path === null) return NO_CONFIG
    let config = configs.get(path)
    if (config === undefined) {
      config = loadEmitOptions(path)
      configs.set(path, config)
    }
    return config
  }

  function oxcOptions(found: Route, emit: EmitOptions): TransformOptions {
    const define = useDefineForClassFields(emit)
    return {
      lang: found.lang,
      sourceType: found.sourceType,
      target: 'esnext',
      sourcemap: true,
      jsx: jsxOptions(emit, options.jsx),
      typescript: {
        onlyRemoveTypeImports: emit.verbatimModuleSyntax === true,
        ...(define ? {} : { removeClassFieldsWithoutInitializer: true }),
      },
      ...(define ? {} : { assumptions: { setPublicClassFields: true } }),
      ...(emit.experimentalDecorators === true
        ? {
            decorator: { legacy: true, emitDecoratorMetadata: emit.emitDecoratorMetadata === true },
          }
        : {}),
      ...(options.define === undefined ? {} : { define: { ...options.define } }),
    }
  }

  // The options for a route and a config, and their text for the key: both are the same for every
  // file that shares them, and a warm run pays for the text on every file.
  const oxcMemo = new Map<LoadedConfig, Map<string, { oxc: TransformOptions; text: string }>>()
  function oxcFor(found: Route, config: LoadedConfig): { oxc: TransformOptions; text: string } {
    let byRoute = oxcMemo.get(config)
    if (byRoute === undefined) {
      byRoute = new Map()
      oxcMemo.set(config, byRoute)
    }
    const routeKey = `${found.lang}:${found.sourceType}`
    let entry = byRoute.get(routeKey)
    if (entry === undefined) {
      const oxc = oxcOptions(found, config.emit)
      // A tsconfig `extends` that can't be found changes what the options are once it can.
      entry = { oxc, text: stableJson([oxc, config.missing]) }
      byRoute.set(routeKey, entry)
    }
    return entry
  }

  const fingerprint = pipelineFingerprint({
    versions: {
      transform: ownVersion(),
      code: options.codeIdentity ?? transformCodeIdentity(),
      // Found as this module's own import of each is (`dependencyVersionOf`).
      oxcTransform: dependencyVersionOf('oxc-transform', {
        manifest: () => import.meta.resolve('oxc-transform/package.json'),
        main: () => import.meta.resolve('oxc-transform'),
      }),
      oxcParser: dependencyVersionOf('oxc-parser', {
        manifest: () => import.meta.resolve('oxc-parser/package.json'),
        main: () => import.meta.resolve('oxc-parser'),
      }),
    },
    typescript: options.typescript,
    nodeVersion: process.version,
    tsconfig: options.tsconfig,
    jsx: options.jsx,
    define: options.define,
    hoist: options.hoist,
    transformers: options.transformers?.fingerprint ?? null,
    runnerForm: options.runnerForm === true,
    instrumenter: options.instrumenter?.name ?? null,
  })
  const cache = options.cache === false ? undefined : createTransformCache(options.cache.dir)
  /**
   * The entry key of a hosted file: the pipeline, the file, its role and the transformer's key:
   * Provino's own for a transformer the host knows, else the transformer's own (without one, as in
   * Jest, the content). The last two are tagged `transformer` and `content`; Provino's own keys
   * carry their own prefix, so no key of one kind equals another's.
   */
  // `sync` and `async` are the two ways a transformer is called: a transformer may make another
  // module format on each (@swc/jest's `processAsync` is always ESM), so they never share an entry,
  // whichever kind of key the file has.
  function hostedKey(
    request: TransformRequest,
    transformerKey: string | null,
    mode: 'sync' | 'async',
  ): string {
    return hashParts([
      fingerprint,
      request.filename,
      request.role,
      request.instrument ? 'instrument' : 'plain',
      mode,
      transformerKey === null ? 'content' : 'transformer',
      transformerKey ?? request.source,
    ])
  }

  /**
   * Hoists the `mock` calls of `code` (when the policy hoists and the file is not a dependency),
   * adding the hoister's map and diagnostics to the step lists. Real Jest hoists in every file its
   * transformer touches, and Vitest's plugin does the same, so the gate is "not a dependency", not
   * "a test or setup file" (B13b Gap 3).
   */
  function applyHoist(
    code: string,
    request: TransformRequest,
    original: string,
    maps: (SourceMapV3 | null)[],
    diagnostics: TransformDiagnostic[],
    policy: HoistPolicy | null = options.hoist,
  ): { code: string; staticMocks: readonly StaticMockCall[]; lateDeps: readonly string[] } {
    if (policy === null || request.role === 'dependency') {
      return { code, staticMocks: [], lateDeps: [] }
    }
    const hoisted = hoistMocks(code, policy, { filename: request.filename, original })
    maps.push(hoisted.map)
    diagnostics.push(...hoisted.diagnostics)
    return { code: hoisted.code, staticMocks: hoisted.staticMocks, lateDeps: hoisted.lateDeps }
  }

  /**
   * Instruments `code` when the request asks for it (U6): the stripped code, or a transformer's
   * output, goes to the instrumenter with the map the earlier steps composed to the source; its
   * step map joins the list. Runs before the hoister, as `babel-plugin-istanbul` runs in Jest's
   * own transform (the hoister's factory rule allows the `cov_*` names it writes).
   */
  function applyInstrument(
    code: string,
    request: TransformRequest,
    maps: (SourceMapV3 | null)[],
    diagnostics: TransformDiagnostic[],
  ): string {
    const { instrumenter } = options
    if (!request.instrument || instrumenter === undefined) return code
    // A file that already failed to parse is not the instrumenter's to report on.
    if (diagnostics.some((d) => d.severity === 'error')) return code
    try {
      const result = instrumenter.instrument(code, request.filename, composeMaps(maps))
      maps.push(result.map)
      return result.code
    } catch (error) {
      diagnostics.push({
        severity: 'error',
        code: 'COVERAGE_INSTRUMENT_FAILED',
        message: error instanceof Error ? error.message : String(error),
      })
      return code
    }
  }

  /**
   * The record for a file a user transformer produced (T3.8). The output is what Jest would run
   * (CommonJS: `supportsStaticESM` is false), so the format comes from its own syntax. It runs as
   * written: Jest's ScriptTransformer moves no mock call after a transformer (babel-jest hoists
   * inside its own transform, as do ts-jest and `@swc/jest`, and a transformer that doesn't hoist
   * leaves every call where it wrote it), so our hoister never runs here. The output has no static
   * mocks and no late imports, and a factory is checked only by a transformer that checks it
   * (babel-plugin-jest-hoist's out-of-scope error, raised inside babel-jest).
   */
  function hostedRecord(
    request: TransformRequest,
    host: JestHost,
    source: HostedSource,
    cacheKey: string,
  ) {
    const { filename } = request
    if (request.instrument && options.instrumenter === undefined && !source.canInstrument) {
      throw instrumenterMissing()
    }
    const maps: (SourceMapV3 | null)[] = [source.map]
    const diagnostics: TransformDiagnostic[] = []
    // Jest's ScriptTransformer: a transformer that says it can instrument does it itself, given
    // `instrument: true`; otherwise the instrumenter runs on its output.
    const instrumented = source.canInstrument
      ? source.code
      : applyInstrument(source.code, request, maps, diagnostics)
    const code = instrumented
    const lang = /\.[cm]?[jt]sx$/.test(filename) ? 'jsx' : 'js'
    const facts = moduleFacts(filename, code, lang, 'unambiguous')
    const format = formatOf(facts, false)
    return {
      code,
      // Maps compose to the original source only when the transformer gave one.
      map: source.map === null ? null : composeMaps(maps),
      format,
      imports: facts.imports,
      staticMocks: [],
      hasTopLevelAwait: facts.hasTopLevelAwait,
      hasDynamicImport: facts.hasDynamicImport,
      lateDeps: [],
      diagnostics,
      cacheKey,
      fromCache: false,
    } satisfies TransformRecord
  }

  /**
   * A file no transform takes, with an extension no route knows (a required `.snap` file, a
   * `.conf` file), runs as written, as CommonJS: Jest's ScriptTransformer passes such a file
   * through unchanged and wraps it as a CommonJS module, and Node loads an unknown extension as
   * `.js`. A project file a transform would take keeps `TRANSFORM_UNSUPPORTED_FILE`. Nothing is
   * hoisted or cached; its `require` calls are still read for the graph. With `instrument` set it
   * is instrumented, as Jest's ScriptTransformer does for a file it leaves untransformed.
   */
  function asWritten(request: TransformRequest): TransformRecord {
    const { filename, source } = request
    if (request.instrument && options.instrumenter === undefined) throw instrumenterMissing()
    const maps: (SourceMapV3 | null)[] = []
    const diagnostics: TransformDiagnostic[] = []
    const code = applyInstrument(source, request, maps, diagnostics)
    const facts = moduleFacts(filename, code, 'js', 'commonjs')
    return {
      code,
      map: maps.length === 0 ? null : composeMaps(maps),
      format: 'cjs',
      imports: facts.imports,
      staticMocks: [],
      hasTopLevelAwait: false,
      hasDynamicImport: facts.hasDynamicImport,
      lateDeps: [],
      diagnostics,
      cacheKey: hashParts([
        fingerprint,
        filename,
        'as-written',
        request.instrument ? 'instrument' : 'plain',
        source,
      ]),
      fromCache: false,
    }
  }

  function instrumenterMissing(): TransformError {
    return new TransformError(
      'TRANSFORM_OPTION_UNSUPPORTED',
      'coverage instrumentation needs an `instrumenter` option.',
    )
  }

  /**
   * A transformer that throws is a `TRANSFORMER_FAILED` error on the record, as for a parse error.
   * A request the pipeline itself can't serve (no instrumenter) is the caller's error, as on the
   * Oxc path, so it is thrown.
   */
  function failedRecord(error: unknown): TransformRecord {
    if (error instanceof TransformError && error.code === 'TRANSFORM_OPTION_UNSUPPORTED') {
      throw error
    }
    return {
      code: '',
      map: null,
      format: 'unknown',
      imports: [],
      staticMocks: [],
      hasTopLevelAwait: false,
      hasDynamicImport: false,
      lateDeps: [],
      diagnostics: [
        {
          severity: 'error',
          code: 'TRANSFORMER_FAILED',
          message: error instanceof Error ? error.message : String(error),
          thrown: { name: error instanceof Error ? error.name : null },
        },
      ],
      cacheKey: '',
      fromCache: false,
    }
  }

  /**
   * Stores a record that came from work, and returns it. With `runnerForm`, an ES module's
   * module-runner form is made first, so it is stored and a warm run doesn't make it again.
   */
  function stored(key: string, filename: string, record: TransformRecord): TransformRecord {
    let result = record
    if (
      options.runnerForm === true &&
      !record.diagnostics.some((diagnostic) => diagnostic.severity === 'error') &&
      usesModuleRunnerForm(record)
    ) {
      try {
        result = { ...record, runner: rewriteModule(filename, record.code) }
      } catch {
        // No form is kept: the failure surfaces, named, when the loader calls `toModuleRunner`.
      }
    }
    cache?.set(key, result)
    return result
  }

  // The Jest dialect's hoister, without Babel's factory-scope check: ts-jest hoists the same calls
  // but checks no factory (hoist-jest.js), so a stand-in file's factories are allowed to read
  // anything. A different policy id keeps its cache entries apart.
  const standInHoist: HoistPolicy | null =
    options.hoist === null
      ? null
      : { ...options.hoist, id: `${options.hoist.id}+no-factory-check`, factoryReferences: 'allow' }
  const standInOptions = new Map<string, { oxc: TransformOptions; text: string }>()
  const FALLBACK = 'provino:stand-in-fallback:'
  const RAW_TRANSFER = rawTransferSupported()

  function standInOxc(found: Route, standIn: StandIn): { oxc: TransformOptions; text: string } {
    const memo = `${standIn.digest}\0${found.lang}:${found.sourceType}`
    let entry = standInOptions.get(memo)
    if (entry === undefined) {
      const oxc: TransformOptions = {
        ...standInOxcOptions(found, standIn.emit),
        ...(options.define === undefined ? {} : { define: { ...options.define } }),
      }
      entry = { oxc, text: stableJson(oxc) }
      standInOptions.set(memo, entry)
    }
    return entry
  }

  /** The note a file that went back to its transformer leaves, so a warm run skips the attempt. */
  function fallbackNote(key: string, reason: string): void {
    cache?.set(key, {
      code: '',
      map: null,
      format: 'unknown',
      imports: [],
      staticMocks: [],
      hasTopLevelAwait: false,
      hasDynamicImport: false,
      lateDeps: [],
      diagnostics: [{ severity: 'warning', code: 'PARSE_ERROR', message: FALLBACK + reason }],
      cacheKey: key,
      fromCache: false,
    })
  }

  function isFallbackNote(record: TransformRecord): boolean {
    return record.diagnostics.some((entry) => entry.message.startsWith(FALLBACK))
  }

  /**
   * The record for a file of a ts-jest rule Provino runs itself: Oxc with the rule's options, the
   * hoister without its factory check, and the guards that send a file ts-jest alone can compile
   * back to the transformer. `null` means the transformer takes the file.
   */
  function transformStandIn(request: TransformRequest, standIn: StandIn): TransformRecord | null {
    const found = route(request.filename)
    if (found === null || found.lang === 'dts') return null
    const { filename, source } = request
    if (request.instrument && options.instrumenter === undefined) throw instrumenterMissing()
    // ts-jest returns JavaScript unchanged unless `allowJs` is on (ts-compiler L286-291).
    if ((found.lang === 'js' || found.lang === 'jsx') && !standIn.allowJs) {
      return asWritten(request)
    }
    const { emit } = standIn
    const { oxc, text: oxcText } = standInOxc(found, standIn)
    // A file whose decorator metadata reads imported declarations depends on what they declare.
    const reads = emit.experimentalDecorators === true && emit.emitDecoratorMetadata === true
    const closure = reads ? standIn.closure(filename, source) : '-'
    if (closure === null) return null
    const blankMode = found.lang === 'ts' && options.define === undefined && request.instrument
    const key = hashParts([
      fingerprint,
      filename,
      request.role,
      request.instrument ? 'instrument' : 'plain',
      'stand-in',
      standInHoist?.id ?? 'none',
      oxcText,
      standIn.digest,
      closure,
      blankMode ? 'blank' : 'oxc',
      source,
    ])
    const hit = cache?.get(key)
    if (hit !== undefined) return isFallbackNote(hit) ? null : hit

    const parsed = parseSync(filename, source, {
      lang: found.lang,
      sourceType: found.sourceType,
      ...(RAW_TRANSFER ? { experimentalRawTransfer: true } : {}),
    })
    const back = (reason: string): null => {
      fallbackNote(key, reason)
      return null
    }
    if (parsed.errors.some((error) => String(error.severity) === 'Error')) {
      return back('the file does not parse')
    }
    const verdict = standInGuards(parsed.program, emit, standIn.probe(filename))
    if (!verdict.ok) return back(`${verdict.guard}: ${verdict.reason}`)

    let code = source
    const maps: (SourceMapV3 | null)[] = []
    const diagnostics: TransformDiagnostic[] = []
    const blanked = blankMode
      ? blankTypeScript(filename, source, {
          onlyRemoveTypeImports:
            emit.verbatimModuleSyntax === true || emit.preserveValueImports === true,
          legacyDecorators: emit.experimentalDecorators === true,
          defineClassFields: standInDefinesFields(emit),
          sourceType: found.sourceType === 'commonjs' ? 'commonjs' : 'module',
        })
      : null
    if (blanked?.ok === true) {
      code = blanked.code
    } else if (found.lang !== 'js' || options.define !== undefined) {
      const result = transformSync(filename, source, oxc)
      if (result.errors.some((error) => String(error.severity) === 'Error')) {
        return back('Oxc reports an error')
      }
      const inlined = inlineHelpers(result.code)
      if (inlined.unknown.length > 0) {
        return back(`a helper Provino has no copy of: ${inlined.unknown.join(', ')}`)
      }
      code = inlined.code
      maps.push(result.map === undefined ? null : toSourceMapV3(result.map))
    }

    code = applyInstrument(code, request, maps, diagnostics)
    const hoisted = applyHoist(code, request, source, maps, diagnostics, standInHoist)
    code = hoisted.code
    const facts = moduleFacts(
      filename,
      source,
      found.lang,
      found.sourceType,
      blanked?.parsed ?? parsed,
    )
    const format =
      found.sourceType === 'commonjs' ? 'cjs' : formatOf(facts, /\.m[jt]s$/.test(filename))
    // tsc's `alwaysStrict` writes the directive into a script; a module is strict already. It sits
    // on the first line with no break, so every line stays where it was.
    if (
      standIn.alwaysStrict &&
      format !== 'esm' &&
      !code.startsWith('#!') &&
      !/^\s*(['"])use strict\1/.test(code)
    ) {
      code = `"use strict";${code}`
    }
    return stored(key, filename, {
      code,
      map: composeMaps(maps),
      format,
      imports: facts.imports,
      staticMocks: hoisted.staticMocks,
      hasTopLevelAwait: facts.hasTopLevelAwait,
      hasDynamicImport: facts.hasDynamicImport,
      lateDeps: hoisted.lateDeps,
      diagnostics,
      cacheKey: key,
      fromCache: false,
    })
  }

  function transform(request: TransformRequest): TransformRecord {
    const host = options.transformers
    if (host?.handles(request.filename) === true) {
      const standIn = host.standInFor?.(request.filename) ?? null
      if (standIn !== null) {
        const made = transformStandIn(request, standIn)
        if (made !== null) return made
      }
      try {
        const transformerKey = host.cacheKey(request)
        const key = hostedKey(request, transformerKey, 'sync')
        const hit = cache?.get(key)
        if (hit !== undefined) return hit
        const source = host.transform(request, transformerKey)
        return stored(key, request.filename, hostedRecord(request, host, source, key))
      } catch (error) {
        return failedRecord(error)
      }
    }
    return transformOxc(request)
  }

  function transformOxc(request: TransformRequest): TransformRecord {
    const found = route(request.filename)
    if (found === null && request.role === 'dependency') return asWritten(request)
    if (found === null) {
      throw new TransformError(
        'TRANSFORM_UNSUPPORTED_FILE',
        `no transform handles ${request.filename}`,
      )
    }
    if (request.instrument && options.instrumenter === undefined) {
      throw instrumenterMissing()
    }
    const { filename, source } = request
    const config = found.lang === 'js' ? NO_CONFIG : configFor(filename)
    const { oxc, text: oxcText } = oxcFor(found, config)
    // D116: in place on the coverage path, so Istanbul's positions are the TypeScript file's.
    // `define` is a replacement, not an erasure, so it keeps Oxc's transform.
    const blankMode =
      found.lang === 'ts' &&
      options.define === undefined &&
      (options.typescript === 'blank' || request.instrument)
    const cacheKey = hashParts([
      fingerprint,
      filename,
      oxcText,
      request.role,
      request.instrument ? 'instrument' : 'plain',
      // The strip that made the code: an entry of one is never served to the other.
      blankMode ? 'blank' : 'oxc',
      source,
    ])
    const hit = cache?.get(cacheKey)
    if (hit !== undefined) return hit

    let code = source
    const maps: (SourceMapV3 | null)[] = []
    const diagnostics: TransformDiagnostic[] = config.missing.map((message) => ({
      severity: 'warning',
      code: 'TSCONFIG_EXTENDS_NOT_FOUND',
      message,
    }))
    const blanked = blankMode
      ? blankTypeScript(filename, source, {
          onlyRemoveTypeImports: config.emit.verbatimModuleSyntax === true,
          legacyDecorators: config.emit.experimentalDecorators === true,
          defineClassFields: useDefineForClassFields(config.emit),
          sourceType: found.sourceType === 'commonjs' ? 'commonjs' : 'module',
        })
      : null
    if (blanked?.ok === true) {
      // Positions are the source's: no map for this step.
      code = blanked.code
    } else if (found.lang !== 'js' || options.define !== undefined) {
      const result = transformSync(filename, source, oxc)
      code = inlineHelpers(result.code).code
      maps.push(result.map === undefined ? null : toSourceMapV3(result.map))
      for (const error of result.errors) diagnostics.push(diagnostic(source, error))
    }

    code = applyInstrument(code, request, maps, diagnostics)
    const hoisted = applyHoist(code, request, source, maps, diagnostics)
    code = hoisted.code
    const { staticMocks, lateDeps } = hoisted

    // The strip parsed the source with the options the facts need: no second parse.
    const facts = moduleFacts(filename, source, found.lang, found.sourceType, blanked?.parsed)
    const format =
      found.sourceType === 'commonjs' ? 'cjs' : formatOf(facts, /\.m[jt]s$/.test(filename))
    return stored(cacheKey, filename, {
      code,
      map: composeMaps(maps),
      format,
      imports: facts.imports,
      staticMocks,
      // `moduleFacts` reads the original source. The `await`s of rewritten imports are not the
      // module's own top-level await: they are late dependencies the loader can load either way (D38).
      hasTopLevelAwait: facts.hasTopLevelAwait,
      hasDynamicImport: facts.hasDynamicImport,
      lateDeps,
      diagnostics,
      cacheKey,
      fromCache: false,
    })
  }

  return {
    transform,
    handles: (filename) => options.transformers?.handles(filename) === true,
    forget: (paths) => options.transformers?.forget(paths),
    transformAsync: async (request) => {
      const host = options.transformers
      if (host?.handles(request.filename) === true) {
        const standIn = host.standInFor?.(request.filename) ?? null
        if (standIn !== null) {
          const made = transformStandIn(request, standIn)
          if (made !== null) return made
        }
        try {
          const transformerKey = await host.cacheKeyAsync(request)
          const key = hostedKey(request, transformerKey, 'async')
          const hit = cache?.get(key)
          if (hit !== undefined) return hit
          const source = await host.transformAsync(request, transformerKey)
          return stored(key, request.filename, hostedRecord(request, host, source, key))
        } catch (error) {
          return failedRecord(error)
        }
      }
      return transformOxc(request)
    },
    fingerprint,
  }
}
