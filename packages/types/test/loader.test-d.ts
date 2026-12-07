// Track 2 §Types → "Type tests that gate CI" (T2.1).
import type {
  FileRegistry,
  FileRegistryOptions,
  IsolationTier,
  LoadActual,
  LoadActualOptions,
  Loader,
  LoaderOptions,
  LoaderWarning,
  MockDecision,
  ModuleId,
  ModuleMockRegistry,
  ModuleMocksContext,
  ModuleMocksFactory,
  ModulePolicy,
  ModuleScopeNames,
  ModuleTransformer,
  NeutralResolution,
  Pragmas,
  RegisterMockOptions,
  Resolver,
  ResolverOptions,
  SerializedLoaderConfig,
  SharedModule,
  SharedModules,
  TierChoice,
  TierSource,
  TierSources,
  TransformRecord,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

declare const loader: Loader
declare const reg: FileRegistry
// The runner's load of a test file can say where its evaluation ends (`ImportFile`'s `evaluated`).
void reg.import('/f.test.ts', undefined, () => undefined)
// @ts-expect-error `evaluated` is a function
void reg.import('/f.test.ts', undefined, 'later')

// No implicit any; return types flow.
expectTypeOf(reg.import('x')).toEqualTypeOf<Promise<unknown>>()
expectTypeOf(reg.require<{ a: number }>('x')).toEqualTypeOf<{ a: number }>()
expectTypeOf(reg.isolateModules(() => 42)).toEqualTypeOf<number>()
expectTypeOf(reg.isolateModulesAsync(async () => 'x')).toEqualTypeOf<Promise<string>>()

// @ts-expect-error the process tier is not a registry tier
loader.createFileRegistry('f', { tier: 'process' })
// @ts-expect-error ModuleId is branded
const bad: ModuleId = '/abs/path.ts'
// @ts-expect-error redirect needs `to`
reg.registerMock('./a', null, { kind: 'redirect' })
// @ts-expect-error a factory mock needs its factory
reg.registerMock('./a', null, { kind: 'factory' })
// A zero-argument factory still satisfies `MockFactory`, and so does one that takes importOriginal.
reg.registerMock('./a', null, { kind: 'factory', factory: () => ({}) })
reg.registerMock('./a', null, {
  kind: 'factory',
  factory: async (importOriginal) => ({ ...((await importOriginal()) as object) }),
})
reg.registerMock('./a', null, { kind: 'unmock' })
// @ts-expect-error the factory's result shape is the policy's, not the spec's
reg.registerMock('./a', null, { kind: 'factory', factory: () => ({}), shape: 'namespace' })

// `using reg = …` works.
expectTypeOf(reg).toExtend<Disposable>()
expectTypeOf(loader).toExtend<Disposable>()

// The loader evaluates Track 3's transform record, synchronously.
expectTypeOf<ReturnType<ModuleTransformer['transform']>>().toEqualTypeOf<TransformRecord>()
expectTypeOf<ModuleTransformer['handles']>().toEqualTypeOf<
  ((filename: string) => boolean) | undefined
>()
expectTypeOf<TransformRecord['hasTopLevelAwait']>().toEqualTypeOf<boolean>()
// Any import(), a computed one too, which has no import record.
expectTypeOf<TransformRecord['hasDynamicImport']>().toEqualTypeOf<boolean>()
// D38: the hoister's rewritten imports, as specifiers.
expectTypeOf<TransformRecord['lateDeps']>().toEqualTypeOf<readonly string[]>()

// B13c: `registerMock` takes `{ virtual?, hoisted? }`.
reg.registerMock('virtual-thing', null, { kind: 'unmock' }, { virtual: true, hoisted: false })
reg.registerMock('./a', '/abs/a.ts' as ModuleId, { kind: 'automock', spy: true }, {})
// @ts-expect-error an option the loader doesn't take
reg.registerMock('./a', null, { kind: 'unmock' }, { spy: true })
// @ts-expect-error `virtual` is a boolean
reg.registerMock('./a', null, { kind: 'unmock' }, { virtual: 'yes' })
expectTypeOf<RegisterMockOptions>().toEqualTypeOf<{
  readonly virtual?: boolean
  readonly hoisted?: boolean
}>()

// B13c: a file's module-mock registry is built by a factory the loader calls with its own
// `loadActual`, resolver and conditions; the per-module bindings come per module.
declare const registry: ModuleMockRegistry
loader.createFileRegistry('/f.test.ts', {
  tier: 'registry',
  moduleMocks: (context) => {
    expectTypeOf(context).toEqualTypeOf<ModuleMocksContext>()
    expectTypeOf(context.loadActual).toEqualTypeOf<LoadActual>()
    expectTypeOf(context.resolver).toEqualTypeOf<Resolver>()
    return registry
  },
  moduleScope: (from) => {
    expectTypeOf(from).toEqualTypeOf<ModuleId>()
    return { jest: {} }
  },
})
// @ts-expect-error the factory must return a registry
loader.createFileRegistry('/f.test.ts', { tier: 'none', moduleMocks: () => ({}) })
// @ts-expect-error the bindings are a record by name, not a list
loader.createFileRegistry('/f.test.ts', { tier: 'none', moduleScope: () => [1] })
expectTypeOf<FileRegistryOptions['moduleMocks']>().toEqualTypeOf<ModuleMocksFactory | undefined>()
expectTypeOf<FileRegistryOptions['entrySource']>().toEqualTypeOf<string | undefined>()
// The file's own `process` is asked for at each edge, so it is a reader, not the object.
expectTypeOf<FileRegistryOptions['fileProcess']>().toEqualTypeOf<
  (() => object | undefined) | undefined
>()
// @ts-expect-error the copy is handed as a reader the loader calls, not as the object
loader.createFileRegistry('/f.test.ts', { tier: 'registry', fileProcess: process })
// @ts-expect-error entrySource is text, not a buffer
const bufferSource: FileRegistryOptions = { tier: 'registry', entrySource: Buffer.alloc(0) }
void bufferSource
expectTypeOf<LoaderOptions['moduleScope']>().toEqualTypeOf<ModuleScopeNames | undefined>()
const scratchLoad: LoadActual = (id, importer, options?: LoadActualOptions) =>
  options?.scratch === true ? `${id} from ${importer}` : null
// @ts-expect-error `scratch` is a boolean
const badLoad: LoadActual = (_id, _importer, options?: { scratch: string }) => options
expectTypeOf(registry.decide('/a.ts', '/b.ts', 'esm', './a')).toEqualTypeOf<MockDecision>()
// @ts-expect-error an edge is `esm`, `cjs` or `builtin`
registry.decide('/a.ts', '/b.ts', 'import')
expectTypeOf(registry.mockFor('./a', '/b.ts')).toEqualTypeOf<unknown>()
expectTypeOf(registry.createMockFromModule('./a', '/b.ts')).toEqualTypeOf<unknown>()
declare const decision: MockDecision
if (decision.mocked) expectTypeOf(decision.id).toEqualTypeOf<string>()
// @ts-expect-error only a mocked decision has an id
decision.id

export { bad, badLoad, scratchLoad }

// T2.6 (B13d): where the node_modules graph is cached, where the loader's warnings go, and whether
// a module-mock registry has anything to decide.
declare const loaderOptions: LoaderOptions
expectTypeOf(loaderOptions.graphCache).toEqualTypeOf<string | null | undefined>()
expectTypeOf(loaderOptions.inlineBudget).toEqualTypeOf<number | undefined>()
expectTypeOf(loaderOptions.onWarning).toEqualTypeOf<
  ((warning: LoaderWarning) => void) | undefined
>()
expectTypeOf<LoaderWarning['code']>().toEqualTypeOf<
  'PROVINO_INLINE_BUDGET' | 'PROVINO_INLINE_DYNAMIC'
>()
expectTypeOf<LoaderWarning['level']>().toEqualTypeOf<'warn' | 'debug'>()
// @ts-expect-error a warning has a known code
const unknownCode: LoaderWarning = { code: 'PROVINO_OTHER', level: 'warn', message: '' }
void unknownCode
// @ts-expect-error exactOptionalPropertyTypes: the cache is `null` for memory, not `undefined`
const undefinedCache: LoaderOptions = { ...loaderOptions, graphCache: undefined }
void undefinedCache
declare const moduleMocks: ModuleMockRegistry
expectTypeOf(moduleMocks.active).returns.toEqualTypeOf<boolean>()
expectTypeOf(moduleMocks.generation).returns.toEqualTypeOf<number>()
expectTypeOf<ModulePolicy['mocksReachShared']>().toEqualTypeOf<boolean>()
expectTypeOf<ModulePolicy['stackFrameNames']>().toEqualTypeOf<'mapped-name' | 'engine'>()
expectTypeOf<ModulePolicy['stackRunnerFrames']>().toEqualTypeOf<'hide' | 'keep'>()
// @ts-expect-error the runner's frames are hidden or kept, nothing else
const dropFrames: ModulePolicy['stackRunnerFrames'] = 'drop'
void dropFrames
expectTypeOf<ModulePolicy['stackHeader']>().toEqualTypeOf<'name-message' | 'engine'>()
// @ts-expect-error the header is Jest's or the engine's, nothing else
const v8Header: ModulePolicy['stackHeader'] = 'v8'
void v8Header

// What a CommonJS module's `module.require` is.
expectTypeOf<ModulePolicy['moduleRequire']>().toEqualTypeOf<'own' | 'none'>()
// @ts-expect-error the module's own require, or none
const sharedRequire: ModulePolicy['moduleRequire'] = 'shared'
void sharedRequire

// What `require('module')` gives: Node's object, or the registry's own class.
expectTypeOf<ModulePolicy['moduleBuiltin']>().toEqualTypeOf<'node' | 'registry'>()
// @ts-expect-error Node's object or the registry's class, nothing else
const sharedModule: ModulePolicy['moduleBuiltin'] = 'shared'
void sharedModule
// The module directories `require.resolve.paths` lists.
expectTypeOf(loaderOptions.moduleDirectories).toEqualTypeOf<readonly string[] | undefined>()
// @ts-expect-error a list of directories, not one
const oneDirectory: LoaderOptions = { ...loaderOptions, moduleDirectories: 'node_modules' }
void oneDirectory

// B23e: an edge resolves by its importer's format (`edgeResolveKind`), `module-sync` joins the
// lookups `moduleSyncCondition` names, and a project's ES-module extensions reach the loader.
expectTypeOf<ModulePolicy['edgeResolveKind']>().toEqualTypeOf<'as-written' | 'importer-format'>()
expectTypeOf<ModulePolicy['moduleSyncCondition']>().toEqualTypeOf<
  'never' | 'import-and-sync-require'
>()
expectTypeOf(loaderOptions.esmExtensions).toEqualTypeOf<readonly string[] | undefined>()
expectTypeOf<SerializedLoaderConfig['esmExtensions']>().toEqualTypeOf<
  readonly string[] | undefined
>()
expectTypeOf<NeutralResolution['esmExtensions']>().toEqualTypeOf<readonly string[] | undefined>()
declare const modulePolicy: ModulePolicy
// @ts-expect-error the kind is a policy value, not a resolve kind
const requireKind: ModulePolicy = { ...modulePolicy, edgeResolveKind: 'require' }
void requireKind
// @ts-expect-error a boolean is not a moduleSyncCondition
const moduleSyncOn: ModulePolicy = { ...modulePolicy, moduleSyncCondition: true }
void moduleSyncOn
// An asset or style import is a module the loader makes (`assetImports`), off unless a native project asks.
expectTypeOf<ModulePolicy['assetImports']>().toEqualTypeOf<'off' | 'built-in'>()
// @ts-expect-error a boolean is not an assetImports value
const assetsOn: ModulePolicy = { ...modulePolicy, assetImports: true }
void assetsOn
// B23f: a shared external that patches a watched global is evaluated per file under a boolean key.
expectTypeOf<ModulePolicy['reevaluatePatchingExternals']>().toEqualTypeOf<boolean>()
// @ts-expect-error exactOptionalPropertyTypes: a required key is never `undefined`
const patchingUndefined: ModulePolicy = { ...modulePolicy, reevaluatePatchingExternals: undefined }
void patchingUndefined
// @ts-expect-error the key is a boolean, not a mode name
const patchingNamed: ModulePolicy = { ...modulePolicy, reevaluatePatchingExternals: 'per-file' }
void patchingNamed
// D262: whether a module reset reaches packages in node_modules is a boolean key.
expectTypeOf<ModulePolicy['resetReachesExternals']>().toEqualTypeOf<boolean>()
// @ts-expect-error the key is a boolean, not a scope name
const resetNamed: ModulePolicy = { ...modulePolicy, resetReachesExternals: 'externals' }
void resetNamed
// @ts-expect-error extensions are a list, not one string
const oneExtension: LoaderOptions = { ...loaderOptions, esmExtensions: '.ts' }
void oneExtension
declare const serialized: SerializedLoaderConfig
// @ts-expect-error exactOptionalPropertyTypes: leave the key out rather than set it to undefined
const noExtensions: SerializedLoaderConfig = { ...serialized, esmExtensions: undefined }
void noExtensions
// @ts-expect-error extensions are strings
const numericExtensions: NeutralResolution = { esmExtensions: [1] }
void numericExtensions

// A project's platform names reach the resolver; a loader may keep claimed files off Node's load.
expectTypeOf<NeutralResolution['platforms']>().toEqualTypeOf<readonly string[] | undefined>()
expectTypeOf<SerializedLoaderConfig['platforms']>().toEqualTypeOf<readonly string[] | undefined>()
expectTypeOf<ResolverOptions['platforms']>().toEqualTypeOf<readonly string[] | undefined>()
expectTypeOf(loaderOptions.claimedNativeLoads).toEqualTypeOf<boolean | undefined>()
// @ts-expect-error platforms are a list of names, not one name
const onePlatform: NeutralResolution = { platforms: 'ios' }
void onePlatform
// @ts-expect-error exactOptionalPropertyTypes: leave the key out rather than set it to undefined
const noPlatforms: SerializedLoaderConfig = { ...serialized, platforms: undefined }
void noPlatforms
// @ts-expect-error the switch is a boolean
const nativeNamed: LoaderOptions = { ...loaderOptions, claimedNativeLoads: 'off' }
void nativeNamed

// T2.11: `tierFor` takes the sources of a tier and says which one won.
expectTypeOf(loader.tierFor).parameters.toEqualTypeOf<[string, TierSources]>()
expectTypeOf(loader.tierFor).returns.toEqualTypeOf<TierChoice>()
expectTypeOf<TierSources['configured']>().toEqualTypeOf<IsolationTier>()
expectTypeOf<TierSources['docblock']>().toEqualTypeOf<Pragmas | undefined>()
expectTypeOf<TierSources['learned']>().toEqualTypeOf<IsolationTier | undefined>()
expectTypeOf<TierSource>().toEqualTypeOf<'config' | 'docblock' | 'learned'>()
expectTypeOf<TierChoice['tier']>().toEqualTypeOf<IsolationTier>()
expectTypeOf<TierChoice['source']>().toEqualTypeOf<TierSource>()
expectTypeOf<TierChoice['warnings']>().toEqualTypeOf<readonly string[]>()
loader.tierFor('f', { configured: 'process' })
loader.tierFor('f', {
  configured: 'none',
  docblock: { 'provino-isolate': ['realm', 'process'] },
  learned: 'realm',
})
// @ts-expect-error the configured tier is the floor, and it is required
loader.tierFor('f', {})
// @ts-expect-error the old three-argument form is gone
loader.tierFor('f', 'registry', {})
// @ts-expect-error a learned tier is a tier
loader.tierFor('f', { configured: 'registry', learned: 'jail' })
// @ts-expect-error a docblock value is text, or a list of text
loader.tierFor('f', { configured: 'registry', docblock: { 'provino-isolate': 1 } })
// @ts-expect-error exactOptionalPropertyTypes: leave `learned` out, don't give it `undefined`
loader.tierFor('f', { configured: 'registry', learned: undefined })
// @ts-expect-error the choice is read-only
loader.tierFor('f', { configured: 'registry' }).warnings.push('x')

// B29b: the none tier's shared modules, an optional member beside compiledModule.
expectTypeOf<Loader['sharedModules']>().toEqualTypeOf<(() => SharedModules) | undefined>()
expectTypeOf<ReturnType<SharedModules['get']>>().toEqualTypeOf<SharedModule | undefined>()
expectTypeOf<SharedModule['reexports']>().toEqualTypeOf<ReadonlySet<string>>()
expectTypeOf<SharedModules['onEvaluated']>().returns.toEqualTypeOf<() => void>()
expectTypeOf<SharedModules['watchExternalLoads']>().returns.toEqualTypeOf<() => void>()
declare const sharedModules: SharedModules
// @ts-expect-error a module id is a ModuleId, not any string
sharedModules.get('/abs/x.ts')
// @ts-expect-error a watcher's end returns whether it saw anything, as Loader.watchExternalLoads' does
sharedModules.watchExternalLoads(() => () => 'yes')
// @ts-expect-error a SharedModule names its re-exports
const _noReexports: SharedModule = { id: '/abs/x.ts' as ModuleId, exports: {}, esm: true }
