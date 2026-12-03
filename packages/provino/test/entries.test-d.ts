// The public API of `provino`'s entry points beside /node (T1.10): the worker API, the ambient
// globals, the environments and the reporters. A user's types come from `provino/*` alone (D234):
// `@provino/types` and the `@provino/env-*` packages carry no API promise, so nothing here imports them.
import { expectTypeOf } from 'expect-type'
import {
  beforeAll,
  describe,
  expect,
  it,
  lazy,
  type ProvinoApi,
  type ProvinoWorkerApiError,
  test,
  type WorkerApi,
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

// The entry is the native API (B27b) and the lazy variables, and no more (`evaluatedLazies` is
// `provino/reporters`', B31).
expectTypeOf<keyof typeof import('provino')>().toEqualTypeOf<
  | 'afterAll'
  | 'afterEach'
  | 'aroundAll'
  | 'aroundEach'
  | 'beforeAll'
  | 'beforeEach'
  | 'describe'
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
  | 'ProvinoWorkerApiError'
>()
// The entry's exports are the native API (`ProvinoApi`). `WorkerApi` (deprecated) is the Jest
// dialect's eight, as the Jest dialect types them: `test` and `it` there have no `extend`.
expectTypeOf(describe).toEqualTypeOf<ProvinoApi['describe']>()
expectTypeOf(it).toEqualTypeOf<ProvinoApi['it']>()
expectTypeOf(test).toEqualTypeOf<ProvinoApi['test']>()
expectTypeOf(expect).toEqualTypeOf<ProvinoApi['expect']>()
expectTypeOf(beforeAll).toEqualTypeOf<ProvinoApi['beforeAll']>()
expectTypeOf<keyof WorkerApi>().toEqualTypeOf<
  'afterAll' | 'afterEach' | 'beforeAll' | 'beforeEach' | 'describe' | 'expect' | 'it' | 'test'
>()
expectTypeOf<WorkerApi['describe']>().toEqualTypeOf<ProvinoApi['describe']>()
expectTypeOf<WorkerApi['expect']>().toEqualTypeOf<ProvinoApi['expect']>()
declare const jestTest: WorkerApi['test']
// @ts-expect-error the Jest dialect's `test` has no `extend`
jestTest.extend({ db: 1 })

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

// The error a use outside a worker throws names the cause by code.
expectTypeOf<ProvinoWorkerApiError['code']>().toEqualTypeOf<
  'PROVINO_NO_WORKER_API' | 'PROVINO_NATIVE_ONLY'
>()
expectTypeOf<ProvinoWorkerApiError>().toExtend<Error>()

// `provino/globals` declares the Jest dialect's eight on `globalThis`, typed as Jest types them,
// and none of the native API's own names.
expectTypeOf(globalThis.describe).toEqualTypeOf<WorkerApi['describe']>()
expectTypeOf(globalThis.expect).toEqualTypeOf<WorkerApi['expect']>()
expectTypeOf(globalThis.test).toEqualTypeOf<WorkerApi['test']>()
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
