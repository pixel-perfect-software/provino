// The public API of `provino`'s entry points beside /node (T1.10): the worker API, the ambient
// globals, the environments and the reporters. A user's types come from `provino/*` alone (D234):
// `@provino/types` and the `@provino/env-*` packages carry no API promise, so nothing here imports them.
import { expectTypeOf } from 'expect-type'
import {
  beforeAll,
  describe,
  expect,
  type FixtureTestApi,
  it,
  type LazyErrorCode,
  lazy,
  type ProvinoApi,
  ProvinoApiError,
  type ProvinoApiErrorCode,
  type ProvinoExpect,
  type SuiteApi,
  type TestApi,
  test,
} from 'provino'
import type {
  ConfigCoverage,
  ConfigError,
  ConfigResolve,
  ConfigTimeouts,
  CoverageReporterName,
  IsolationTier,
  MetricThresholds,
  PoolKind,
  ProjectConfig,
  ProvinoConfigInput,
} from 'provino/config'
import {
  type BuiltinEnvironment,
  type BuiltinEnvironmentName,
  type EnvironmentOptionsMap,
  type HappyDomEnvironmentOptions,
  happyDomEnvironment,
  type JsdomEnvironmentOptions,
  jsdomEnvironment,
  type NodeEnvironmentError,
  nodeEnvironment,
} from 'provino/environment'
import 'provino/globals'
import {
  type CoverageMetric,
  type CoverageSummary,
  defaultReporter,
  defineReporter,
  type FileInfo,
  type FileResult,
  type FileTask,
  type Reporter,
  type ReporterEvents,
  type ReporterHandlers,
  type RunEndReason,
  type RunInfo,
  type RunSummary,
  type RuntimeEventOf,
  type SerializedError,
  type SuiteTask,
  type TaskResult,
  type TestTask,
  type WorkerExit,
} from 'provino/reporters'

// The entry is the native API (B27b) and the lazy variables, and no more.
expectTypeOf<keyof typeof import('provino')>().toEqualTypeOf<
  | 'afterAll'
  | 'afterEach'
  | 'aroundAll'
  | 'aroundEach'
  | 'beforeAll'
  | 'beforeEach'
  | 'describe'
  | 'evaluatedLazies'
  | 'expect'
  | 'fn'
  | 'importActual'
  | 'isMockFunction'
  | 'isolateModules'
  | 'isolateModulesAsync'
  | 'mock'
  | 'mocked'
  | 'mocks'
  | 'requireActual'
  | 'resetModules'
  | 'unmock'
  | 'unstubAllEnvs'
  | 'unstubAllGlobals'
  | 'onTestFailed'
  | 'onTestFinished'
  | 'replaceProperty'
  | 'spyOn'
  | 'stubEnv'
  | 'stubGlobal'
  | 'suite'
  | 'timers'
  | 'includeContext'
  | 'includeExamples'
  | 'it'
  | 'itBehavesLike'
  | 'lazy'
  | 'LazyError'
  | 'sharedContext'
  | 'sharedExamples'
  | 'test'
  | 'ProvinoApiError'
>()
// The entry's exports are the native API (`ProvinoApi`), and its parts have names of their own, so
// a helper can be typed against them.
expectTypeOf(describe).toEqualTypeOf<ProvinoApi['describe']>()
expectTypeOf(it).toEqualTypeOf<ProvinoApi['it']>()
expectTypeOf(test).toEqualTypeOf<ProvinoApi['test']>()
expectTypeOf(expect).toEqualTypeOf<ProvinoApi['expect']>()
expectTypeOf(beforeAll).toEqualTypeOf<ProvinoApi['beforeAll']>()
expectTypeOf<ProvinoApi['describe']>().toEqualTypeOf<SuiteApi>()
expectTypeOf<ProvinoApi['it']>().toEqualTypeOf<FixtureTestApi>()
expectTypeOf<ProvinoApi['expect']>().toEqualTypeOf<ProvinoExpect>()
expectTypeOf<FixtureTestApi>().toExtend<TestApi>()
declare const plainTest: TestApi
// @ts-expect-error a plain `TestApi` has no `extend`; `FixtureTestApi` does
plainTest.extend({ db: 1 })
// `WorkerApi` is gone: `provino/globals` is typed with the names above.
// @ts-expect-error no WorkerApi export
export type NoWorkerApi = import('provino').WorkerApi
// `LazyErrorCode` is written out, so the API report lists every code.
expectTypeOf<LazyErrorCode>().toEqualTypeOf<
  | 'LAZY_RESERVED'
  | 'LAZY_DUPLICATE'
  | 'LAZY_INVALID'
  | 'LAZY_NOT_COLLECTING'
  | 'LAZY_NO_TEST'
  | 'LAZY_UNDEFINED'
  | 'LAZY_SCOPE'
  | 'LAZY_CYCLE'
  | 'LAZY_EAGER_PENDING'
  | 'LAZY_IN_CLEANUP'
  | 'LAZY_BAD_CONTEXT'
  | 'LAZY_READONLY'
  | 'LAZY_NO_RUNTIME'
  | 'LAZY_TIMEOUT'
>()

// `lazy` is typed by chaining: a read of a key that was never defined is an error.
const $lazy = lazy.let('user', () => ({ name: 'Ada' })).let('greeting', ({ user }) => user.name)
expectTypeOf($lazy.greeting).toEqualTypeOf<string>()
// @ts-expect-error 'missing' was never defined
$lazy.missing

// A suite takes a name and a body; a test takes a name and a function.
describe('suite', () => {
  it('passes', () => {
    expect(1).toBe(1)
  })
})
// @ts-expect-error a suite needs a name and a body
describe()
// @ts-expect-error a test's body is a function
it('x', 'not a function')

// One error class for the API (D235): `(code, message, options?)`, with every code it throws, the
// two an export throws outside a worker included.
expectTypeOf<ProvinoApiError['code']>().toEqualTypeOf<ProvinoApiErrorCode>()
expectTypeOf<'PROVINO_NO_WORKER_API'>().toExtend<ProvinoApiErrorCode>()
expectTypeOf<'PROVINO_NATIVE_ONLY'>().toExtend<ProvinoApiErrorCode>()
expectTypeOf<'API_MOCK_FACTORY'>().toExtend<ProvinoApiErrorCode>()
expectTypeOf(
  new ProvinoApiError('PROVINO_NO_WORKER_API', 'message', { cause: new Error('x') }),
).toExtend<Error>()
// @ts-expect-error the code comes first
new ProvinoApiError('describe', 'PROVINO_NO_WORKER_API')
// @ts-expect-error not a code
new ProvinoApiError('PROVINO_OTHER', 'message')
// @ts-expect-error `ProvinoWorkerApiError` is gone (D235)
export type NoWorkerApiError = import('provino').ProvinoWorkerApiError

// `provino/globals` declares the Jest dialect's eight on `globalThis`, typed with `provino`'s own
// types (no `extend` on `it` and `test`), and none of the native API's own names.
expectTypeOf(globalThis.describe).toEqualTypeOf<SuiteApi>()
expectTypeOf(globalThis.expect).toEqualTypeOf<ProvinoExpect>()
expectTypeOf(globalThis.test).toEqualTypeOf<TestApi>()
expectTypeOf(globalThis.it).toEqualTypeOf<TestApi>()
expectTypeOf(globalThis.beforeAll).toEqualTypeOf<ProvinoApi['beforeAll']>()
// @ts-expect-error `fn` is the native API's; a Jest project's globals have no `fn`
globalThis.fn
// @ts-expect-error nor `timers`
globalThis.timers
// @ts-expect-error the Jest-typed global `test` has no `extend`
globalThis.test.extend({ db: 1 })

// `provino/environment`: the three shipped environments, their options and their errors. The
// authoring API (`defineEnvironment`, `Environment`, `EnvironmentSetupContext` …) is not public
// until a config can name a custom environment (D234).
expectTypeOf(nodeEnvironment.name).toEqualTypeOf<'node'>()
expectTypeOf(jsdomEnvironment.name).toEqualTypeOf<'jsdom'>()
// Each is typed by its name only: how it is built is the engine's, not the frozen surface.
expectTypeOf(nodeEnvironment).toEqualTypeOf<BuiltinEnvironment<'node'>>()
expectTypeOf(jsdomEnvironment).toEqualTypeOf<BuiltinEnvironment<'jsdom'>>()
expectTypeOf(happyDomEnvironment).toEqualTypeOf<BuiltinEnvironment<'happy-dom'>>()
expectTypeOf<BuiltinEnvironmentName>().toEqualTypeOf<'node' | 'jsdom' | 'happy-dom'>()
// @ts-expect-error no `setup` in the public type
nodeEnvironment.setup
// @ts-expect-error nor `realms`
jsdomEnvironment.realms
// @ts-expect-error nor `prepare`
happyDomEnvironment.prepare
expectTypeOf<NodeEnvironmentError>().toExtend<Error>()
expectTypeOf<EnvironmentOptionsMap['jsdom']>().toEqualTypeOf<JsdomEnvironmentOptions>()
expectTypeOf<EnvironmentOptionsMap['happy-dom']>().toEqualTypeOf<HappyDomEnvironmentOptions>()

// @ts-expect-error the authoring API is not exported
export type NoEnvironment = import('provino/environment').Environment
// @ts-expect-error nor is defineEnvironment
export type NoDefineEnvironment = typeof import('provino/environment')['defineEnvironment']

expectTypeOf(happyDomEnvironment.name).toEqualTypeOf<'happy-dom'>()
expectTypeOf<HappyDomEnvironmentOptions>().toEqualTypeOf<{
  readonly url?: string
  readonly width?: number
  readonly height?: number
  readonly settings?: Readonly<Record<string, unknown>>
}>()
// @ts-expect-error the happy-dom `width` is a number
export const badWidth: HappyDomEnvironmentOptions = { width: '640' }

// `provino/reporters`: a reporter is an object of hooks, built by `defineReporter`.
expectTypeOf(defineReporter).toBeFunction()
expectTypeOf(defineReporter({ name: 'x' })).toExtend<Reporter>()
// @ts-expect-error a reporter has a name
defineReporter({})
expectTypeOf(defaultReporter).toBeFunction()
expectTypeOf<ReporterEvents['run:end']>().toEqualTypeOf<[summary: RunSummary]>()

// A custom reporter can name every type its handlers receive, with no `@provino/types` (D234).
expectTypeOf<RunEndReason>().toEqualTypeOf<
  'passed' | 'failed' | 'interrupted' | 'terminated' | 'hangup'
>()
expectTypeOf<ReporterEvents['run:start']>().toEqualTypeOf<
  [info: RunInfo, files: readonly FileInfo[]]
>()
expectTypeOf<ReporterEvents['file:end']>().toEqualTypeOf<[result: FileResult]>()
expectTypeOf<ReporterEvents['file:end'][0]['file']>().toEqualTypeOf<FileInfo>()
expectTypeOf<ReporterEvents['task:start'][0]>().toEqualTypeOf<SuiteTask | TestTask>()
expectTypeOf<ReporterEvents['hook:start'][0]>().toEqualTypeOf<FileTask | SuiteTask>()
expectTypeOf<ReporterEvents['coverage']>().toEqualTypeOf<[summary: CoverageSummary]>()
expectTypeOf<ReporterEvents['error'][0]>().toEqualTypeOf<SerializedError>()
expectTypeOf<ReporterEvents['test:attempt-end'][1]>().toEqualTypeOf<
  RuntimeEventOf<'test-attempt-end'>
>()
expectTypeOf<FileResult['workerExit']>().toEqualTypeOf<WorkerExit | undefined>()
expectTypeOf<FileResult['errors']>().toEqualTypeOf<readonly SerializedError[]>()
expectTypeOf<TestTask['type']>().toEqualTypeOf<'test'>()
expectTypeOf<TaskResult['errors']>().toEqualTypeOf<readonly SerializedError[]>()
expectTypeOf<keyof CoverageSummary['totals']>().toEqualTypeOf<CoverageMetric>()
expectTypeOf<ReporterHandlers['run:end']>().toEqualTypeOf<
  ((summary: RunSummary) => void | Promise<void>) | undefined
>()
// A handler written against the exported types is a reporter.
expectTypeOf({
  name: 'mine',
  'file:end': (result: FileResult) => {
    void result.file.path
  },
}).toExtend<Reporter>()
// @ts-expect-error a handler takes the event's own arguments: `run:end` gets a summary, not a file result
const wrongHandler: Reporter = { name: 'bad', 'run:end': (result: FileResult) => void result }
// @ts-expect-error there is no such event
const wrongEvent: Reporter = { name: 'bad', 'file:finished': () => {} }

// `provino/config`: the config types and the error a bad config throws.
expectTypeOf<ProvinoConfigInput>().toExtend<ProjectConfig>()
expectTypeOf<ConfigError>().toExtend<Error>()
expectTypeOf<ProvinoConfigInput['pool']>().toEqualTypeOf<PoolKind | undefined>()
expectTypeOf<ProvinoConfigInput['coverage']>().toEqualTypeOf<ConfigCoverage | undefined>()
expectTypeOf<CoverageReporterName>().toBeString()
expectTypeOf<'lcovonly'>().toExtend<CoverageReporterName>()
expectTypeOf<'pdf'>().not.toExtend<CoverageReporterName>()
expectTypeOf<MetricThresholds>().toEqualTypeOf<{
  readonly statements?: number
  readonly branches?: number
  readonly functions?: number
  readonly lines?: number
}>()
// @ts-expect-error a threshold is a number
export const badThreshold: MetricThresholds = { lines: '80' }
expectTypeOf<ProjectConfig['timeouts']>().toEqualTypeOf<ConfigTimeouts | undefined>()
expectTypeOf<ProjectConfig['resolve']>().toEqualTypeOf<ConfigResolve | undefined>()
expectTypeOf<ProjectConfig['isolation']>().toEqualTypeOf<IsolationTier | undefined>()

import { defineConfig } from 'provino/config'

expectTypeOf(defineConfig({ include: ['a'] })).toExtend<ProvinoConfigInput>()
// @ts-expect-error an unknown key is an error
defineConfig({ incude: ['a'] })
// @ts-expect-error `dialects` is gone (D234): `dialect: 'jest'` names the Jest dialect
defineConfig({ dialects: [] })
// The environment is one of the built-in names.
expectTypeOf<ProjectConfig['environment']>().toEqualTypeOf<
  'node' | 'jsdom' | 'happy-dom' | undefined
>()
defineConfig({ environment: 'happy-dom' })
// @ts-expect-error a config names only a built-in environment
defineConfig({ environment: 'my-env' })
// `realm` is not built, so it is no tier a config can name.
expectTypeOf<IsolationTier>().toEqualTypeOf<'none' | 'registry' | 'process'>()
// @ts-expect-error the realm tier is not built
defineConfig({ isolation: 'realm' })
// @ts-expect-error `plugins` is gone: plugins are not built
defineConfig({ plugins: [{ name: 'msw' }] })
// @ts-expect-error `alsoServe` is gone
export const alsoServe: ProjectConfig = { name: 'a', alsoServe: ['jest'] }
// @ts-expect-error `PluginRegistry` is not exported
export type NoPluginRegistry = import('provino/config').PluginRegistry
// The project and run keys are the exported interfaces' own.
expectTypeOf<ProjectConfig['name']>().toEqualTypeOf<string | undefined>()
expectTypeOf<ProvinoConfigInput['maxWorkers']>().toEqualTypeOf<number | undefined>()
expectTypeOf<ProvinoConfigInput['projects']>().toEqualTypeOf<
  readonly (ProjectConfig | string)[] | undefined
>()
// A config function sees `command: 'watch'` under `provino run --watch`.
defineConfig(({ command }) => ({ include: [command === 'watch' ? 'a' : 'b'] }))
