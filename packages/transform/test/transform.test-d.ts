// The public API of @provino/transform.
import {
  type CreateJestHostOptions,
  type CreatePipeline,
  createJestHost,
  createPipeline,
  createTransformCache,
  type HostedSource,
  type JestHost,
  lockfileHash,
  type ModuleRunnerOutput,
  type PipelineOptions,
  type PruneResult,
  prepareCache,
  pruneCache,
  readTsJestMode,
  type TransformCache,
  type TransformError,
  type TransformErrorCode,
  type TransformParseFailure,
  type TsJestMode,
  type TsJestModeResult,
  toModuleRunner,
  usesModuleRunnerForm,
} from '@provino/transform'
import type {
  ModuleTransformer,
  Pipeline,
  RunnerEdit,
  RunnerForm,
  SerializedTransformConfig,
  TransformRecord,
  TransformRequest,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

expectTypeOf(createPipeline).toEqualTypeOf<CreatePipeline>()
const options: PipelineOptions = {
  root: '/',
  typescript: 'oxc',
  tsconfig: 'auto',
  hoist: null,
  cache: false,
}
const pipeline = createPipeline(options)
expectTypeOf(pipeline).toEqualTypeOf<Pipeline>()
// The loader takes a pipeline as its transformer.
expectTypeOf(pipeline).toExtend<ModuleTransformer>()
expectTypeOf(
  pipeline.transform({
    filename: '/a.ts',
    source: '',
    role: 'test',
    consumer: 'import',
    instrument: false,
  }),
).toEqualTypeOf<TransformRecord>()
expectTypeOf<TransformError['code']>().toEqualTypeOf<TransformErrorCode>()

// @ts-expect-error the hoist policy is required (null to skip)
createPipeline({ root: '/', typescript: 'oxc', tsconfig: 'auto', cache: false })
// @ts-expect-error not a TypeScript mode
createPipeline({ ...options, typescript: 'babel' })
createPipeline({ ...options, cache: { dir: '/tmp' } })
// @ts-expect-error `true` names no directory
createPipeline({ ...options, cache: true })
// @ts-expect-error the cache option takes a `dir`
createPipeline({ ...options, cache: {} })
// @ts-expect-error not a JSX runtime
createPipeline({ ...options, jsx: { runtime: 'preserve' } })
// B20 (Q3): the module-runner form is opt-in, and its record field is optional.
createPipeline({ ...options, runnerForm: true })
// @ts-expect-error a flag, not a version
createPipeline({ ...options, runnerForm: '1' })
expectTypeOf<TransformRecord['runner']>().toEqualTypeOf<RunnerForm | undefined>()
expectTypeOf<RunnerForm['edits']>().toEqualTypeOf<readonly RunnerEdit[]>()
declare const form: RunnerForm
// @ts-expect-error readonly
form.deps.push('./x')
// @ts-expect-error `toModuleRunner` takes a record, not code
toModuleRunner('/a.ts', 'export {}')
expectTypeOf(toModuleRunner).returns.toEqualTypeOf<ModuleRunnerOutput>()
// The one predicate for "the loader runs this record in module-runner form".
expectTypeOf(usesModuleRunnerForm).returns.toEqualTypeOf<boolean>()
declare const record: TransformRecord
usesModuleRunnerForm(record)
usesModuleRunnerForm({ format: 'unknown', hasDynamicImport: true })
// @ts-expect-error a computed import() is no import record: it reads `hasDynamicImport`
usesModuleRunnerForm({ format: 'unknown', imports: [] })
// @ts-expect-error it reads the record's format and imports, not its code
usesModuleRunnerForm('export {}')

// T3.8: the Jest transformer host. It is created from the serialized config, in the worker.
declare const transformConfig: SerializedTransformConfig
declare const request: TransformRequest
expectTypeOf(createJestHost).parameter(0).toEqualTypeOf<SerializedTransformConfig>()
expectTypeOf(createJestHost).parameter(1).toEqualTypeOf<CreateJestHostOptions | undefined>()
expectTypeOf(createJestHost).returns.toEqualTypeOf<Promise<JestHost>>()
declare const host: JestHost
expectTypeOf(host.handles).returns.toEqualTypeOf<boolean>()
expectTypeOf(host.transform(request, null)).toEqualTypeOf<HostedSource>()
expectTypeOf(host.transformAsync(request, null)).toEqualTypeOf<Promise<HostedSource>>()
// The seam for T3.6's fingerprint: the transformer's own cache key, when it has one.
expectTypeOf(host.cacheKey(request)).toEqualTypeOf<string | null>()
expectTypeOf<HostedSource['transformerCacheKey']>().toEqualTypeOf<string | null>()
// Whether the hoister checks this output's mock factories: the matched rule's, always decided.
expectTypeOf<HostedSource['checksMockFactories']>().toEqualTypeOf<boolean>()
const ruleOf: SerializedTransformConfig['rules'][number] = {
  pattern: 'x',
  transformer: { module: '/t.cjs', export: 'default' },
  options: null,
  checksMockFactories: true,
}
expectTypeOf(ruleOf.checksMockFactories).toEqualTypeOf<boolean | undefined>()
const badRule: SerializedTransformConfig['rules'][number] = {
  ...ruleOf,
  // @ts-expect-error the flag is a boolean, not a transformer's name
  checksMockFactories: 'babel-jest',
}
void badRule
createPipeline({ ...options, transformers: host })
// @ts-expect-error the pipeline takes a host, not the serialized config
createPipeline({ ...options, transformers: transformConfig })
// @ts-expect-error a host is built from a config, not from rules alone
createJestHost({ rules: [] })

// A caller that wants to know how many transformers the host loaded passes the counter in, and the
// host can be told to forget changed files.
expectTypeOf<NonNullable<CreateJestHostOptions['stats']>['loads']>().toEqualTypeOf<number>()
expectTypeOf(host.forget).toEqualTypeOf<(paths: readonly string[]) => void>()
// @ts-expect-error the host no longer exposes its counter
host.stats
// @ts-expect-error the load wrapper is a function, not a flag
createJestHost(transformConfig, { wrapLoad: true })
// @ts-expect-error the cache directory is a path or false
createJestHost(transformConfig, { cacheDir: 1 })
createJestHost(transformConfig, { cacheDir: false, wrapLoad: (load) => load() })

// T3.6: the cache's own API.
const cache = createTransformCache('/tmp/provino-cache')
expectTypeOf(cache).toEqualTypeOf<TransformCache>()
expectTypeOf(cache.get('k')).toEqualTypeOf<TransformRecord | undefined>()
expectTypeOf(cache.set).parameters.toEqualTypeOf<[string, TransformRecord]>()
expectTypeOf(lockfileHash('/')).toEqualTypeOf<string | null>()
expectTypeOf(prepareCache('/tmp/x', null)).toEqualTypeOf<boolean>()
expectTypeOf(prepareCache('/tmp/x', 'h', { rm: () => {} })).toEqualTypeOf<boolean>()
// @ts-expect-error the wipe takes a path and the two options
prepareCache('/tmp/x', 'h', { rm: (_path: number) => {} })
expectTypeOf(pruneCache('/tmp/x')).toEqualTypeOf<PruneResult>()
expectTypeOf(pruneCache('/tmp/x', 1024)).toEqualTypeOf<PruneResult>()
// @ts-expect-error the directory is a string
createTransformCache(undefined)
// @ts-expect-error the cap is a number
pruneCache('/tmp/x', '1 MB')
// The host takes the cache key the caller already asked for.
expectTypeOf<Parameters<JestHost['transform']>>().toEqualTypeOf<
  [request: TransformRequest, cacheKey: string | null]
>()

// A syntax error the parser reported is typed on the error; every other failure has none.
declare const transformFailure: TransformError
expectTypeOf(transformFailure.parse).toEqualTypeOf<TransformParseFailure | undefined>()
expectTypeOf<TransformParseFailure>().toEqualTypeOf<{
  readonly reason: string
  readonly line: number
  readonly column: number
}>()
// @ts-expect-error: the parse failure is read-only
transformFailure.parse = undefined

// The ts-jest opt-out key: read from the nearest package.json, through a read function.
expectTypeOf<TsJestMode>().toEqualTypeOf<'native' | 'run'>()
expectTypeOf(readTsJestMode('/app', () => null)).toEqualTypeOf<TsJestModeResult>()
declare const modeResult: TsJestModeResult
if (modeResult.ok) {
  expectTypeOf(modeResult.mode).toEqualTypeOf<TsJestMode>()
  expectTypeOf(modeResult.source).toEqualTypeOf<string | null>()
  // @ts-expect-error a valid result carries no message
  modeResult.message
} else {
  expectTypeOf(modeResult.message).toEqualTypeOf<string>()
  // @ts-expect-error an invalid result carries no mode
  modeResult.mode
}
// @ts-expect-error not a mode the key takes
const badMode: TsJestMode = 'maybe'
void badMode
// @ts-expect-error the root is a path, not a file's text
readTsJestMode(1, () => null)
// @ts-expect-error the read function takes a path, not none
readTsJestMode('/app', (text: number) => String(text))
