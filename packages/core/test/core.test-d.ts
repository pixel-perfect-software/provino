// The public API of @provino/core, and B07's check for T6.1 (build-plan §4 D.23): the runtime's
// host satisfies Track 6's `LazyHost`, which replaces the "Track 5 acknowledges" sign-off.
import {
  type CoreError,
  type CoreErrorCode,
  type CurrentTestService,
  createRuntime,
  currentTest,
  type HookSuite,
  type ProcessLike,
  type RunFileOptions,
  type Runtime,
  type RuntimeApi,
  type RuntimeOptions,
  serializeError,
  type TestApi,
  type TryTaskInfo,
  type TryTaskListener,
} from '@provino/core'
import type {
  CurrentTest,
  ImportFile,
  LazyHost,
  SerializedError,
  TaskId,
  TaskResult,
  TestContext,
  TestTask,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

// T6.1 / §4 D.23: the executor's host is a `LazyHost`, and the lookup is a `CurrentTest`.
expectTypeOf<Runtime['lazyHost']>().toExtend<LazyHost>()
expectTypeOf(currentTest).toExtend<CurrentTest>()
expectTypeOf<CurrentTestService['running']>().returns.toEqualTypeOf<
  ReturnType<CurrentTest['get']>
>()

// Building a runtime and running a file.
declare const options: RuntimeOptions
expectTypeOf(createRuntime(options)).toEqualTypeOf<Promise<Runtime>>()
expectTypeOf<Runtime['runFile']>().returns.toEqualTypeOf<Promise<TaskResult>>()
expectTypeOf<RuntimeOptions['importFile']>().toEqualTypeOf<ImportFile>()
// @ts-expect-error the worker must pass the loader's import: core never imports the loader
createRuntime({ ...options, importFile: undefined })
// @ts-expect-error exactOptionalPropertyTypes: `ci` is omitted, not undefined
createRuntime({ ...options, ci: undefined })

// A line filter belongs to one file, so it's a `runFile` option, not a runtime one.
declare const runtime: Runtime
// The file's default retry (Jest's `jest.retryTimes`) is a count and a delay, and may set the
// policy's `timing` and `keepEarlierErrors`; `undefined` clears it.
runtime.setDefaultRetry({ count: 2, delay: 0 })
runtime.setDefaultRetry({ count: 2, delay: 0, timing: 'immediate', keepEarlierErrors: true })
runtime.setDefaultRetry(undefined)
// Whether the running file's run has begun (jest-circus's `run_start`): a plain boolean read.
expectTypeOf(runtime.runStarted()).toEqualTypeOf<boolean>()
// @ts-expect-error it takes no argument
runtime.runStarted(true)
// @ts-expect-error it is a method, not a flag
const started: boolean = runtime.runStarted
// @ts-expect-error the delay is required: a missing one is a decision the dialect must make
runtime.setDefaultRetry({ count: 2 })
// @ts-expect-error the count is a number
runtime.setDefaultRetry({ count: '2', delay: 0 })
// @ts-expect-error `timing` is the policy's: `deferred` or `immediate`
runtime.setDefaultRetry({ count: 2, delay: 0, timing: 'later' })
// @ts-expect-error `immediate` and `logErrors` are gone: they are `timing` and `keepEarlierErrors`
runtime.setDefaultRetry({ count: 2, delay: 0, immediate: true, logErrors: false })
// A describe block's own retry (Jest's `retryTimes(n, { entireDescribe: true })`): a count, and
// optionally whether to keep the dropped attempts' errors and how long to wait. The answer says
// whether the block could take it.
runtime.setDescribeRetry({ numRetries: 2 })
runtime.setDescribeRetry({ numRetries: 2, logErrorsBeforeRetry: true, waitBeforeRetry: 50 })
expectTypeOf(runtime.setDescribeRetry({ numRetries: 1 })).toEqualTypeOf<'set' | 'started'>()
// @ts-expect-error the count is required
runtime.setDescribeRetry({ waitBeforeRetry: 50 })
// @ts-expect-error the count is a number
runtime.setDescribeRetry({ numRetries: '2' })
// A randomized file is shuffled from a seed: an option of that file, a number.
expectTypeOf<RunFileOptions['shuffleSeed']>().toEqualTypeOf<number | undefined>()
void runtime.runFile('/a.test.ts', { shuffleSeed: 1234 })
// @ts-expect-error the seed is a number
void runtime.runFile('/a.test.ts', { shuffleSeed: '1234' })
// @ts-expect-error the seed belongs to one file's run, not to the runtime
createRuntime({ ...options, shuffleSeed: 1 })
expectTypeOf<Parameters<Runtime['runFile']>[1]>().toEqualTypeOf<RunFileOptions | undefined>()
expectTypeOf<RunFileOptions['lines']>().toEqualTypeOf<readonly number[] | undefined>()
void runtime.runFile('/a.test.ts', { lines: [3, 7] })
void runtime.runFile('/a.test.ts')
// @ts-expect-error `lines` moved to `runFile`: each file has its own
createRuntime({ ...options, lines: [3] })
// @ts-expect-error a line is a number
void runtime.runFile('/a.test.ts', { lines: ['3'] })

// `-t` and test ids can also be given for one file; they replace the runtime's for that file.
expectTypeOf<RunFileOptions['testNamePattern']>().toEqualTypeOf<string | RegExp | undefined>()
expectTypeOf<RunFileOptions['testIds']>().toEqualTypeOf<readonly string[] | undefined>()
void runtime.runFile('/a.test.ts', { testNamePattern: /x/, testIds: ['t1'] })
// @ts-expect-error a pattern is a string or a RegExp
void runtime.runFile('/a.test.ts', { testNamePattern: 3 })
// @ts-expect-error ids are strings
void runtime.runFile('/a.test.ts', { testIds: [1] })

// The coordinator assigns the file's id (D23); a standalone runtime computes its own.
expectTypeOf<RunFileOptions['fileId']>().toEqualTypeOf<TaskId | undefined>()
declare const fileId: TaskId
void runtime.runFile('/a.test.ts', { fileId })
// @ts-expect-error an id is a `TaskId`, not any string
void runtime.runFile('/a.test.ts', { fileId: 'abc' })
// @ts-expect-error exactOptionalPropertyTypes: omit `fileId`, don't pass undefined
void runtime.runFile('/a.test.ts', { fileId: undefined })

// A file is cancelled through its own signal (T5.12); the runtime has no cancel of its own.
expectTypeOf<RunFileOptions['signal']>().toEqualTypeOf<AbortSignal | undefined>()
void runtime.runFile('/a.test.ts', { signal: new AbortController().signal })
// @ts-expect-error a cancel is an AbortSignal, not a flag
void runtime.runFile('/a.test.ts', { signal: true })
// @ts-expect-error the cancel belongs to one file's run: `signal`, not `Runtime.cancel`
runtime.cancel('bail')
expectTypeOf<'CORE_CANCELLED'>().toExtend<CoreErrorCode>()
// A serialized error keeps only the matcher's name and verdict.
expectTypeOf<SerializedError['matcherResult']>().toEqualTypeOf<
  { readonly name: string; readonly pass: boolean } | undefined
>()

// Errors carry a stable code.
expectTypeOf<CoreError['code']>().toEqualTypeOf<CoreErrorCode>()
expectTypeOf<'CORE_LATE_REGISTRATION'>().toExtend<CoreErrorCode>()
// @ts-expect-error not a core error code
expectTypeOf<'CORE_NOPE'>().toExtend<CoreErrorCode>()
expectTypeOf(serializeError(new Error('x'))).toEqualTypeOf<SerializedError>()

declare const api: RuntimeApi
const { test, describe, beforeEach, beforeAll, aroundEach, onTestFinished } = api

// Tests: a context-first body, a timeout third, or options second.
test('ctx', (ctx) => {
  expectTypeOf(ctx).toEqualTypeOf<TestContext>()
  expectTypeOf(ctx.skip('note')).toBeNever()
})
test('timeout', () => undefined, 100)
test('options', { timeout: 100, retry: 2, concurrent: true, tags: ['slow'] }, () => undefined)
// `retry` is a count, or Vitest's object: a delay, and a condition that is a RegExp or a function.
test('retry object', { retry: { count: 2, delay: 100, condition: /flaky/ } }, () => undefined)
test('retry function', { retry: { condition: (error) => error.message === 'x' } }, () => undefined)
// @ts-expect-error a condition is a RegExp or a function, not a string
test('retry condition string', { retry: { condition: 'flaky' } }, () => undefined)
// @ts-expect-error the count is a number
test('retry count string', { retry: { count: '2' } }, () => undefined)
test('todo without a body')
// @ts-expect-error options go second, never third
test('options third', () => undefined, { timeout: 100 })
// @ts-expect-error the timeout is a number of ms
test('bad timeout', () => undefined, '100')
// @ts-expect-error an unknown option
test('bad option', { timeot: 100 }, () => undefined)

// Modifiers chain, and every chain is a TestApi.
expectTypeOf(test.only.concurrent.skip).toEqualTypeOf<TestApi>()
expectTypeOf(test.skipIf(true)).toEqualTypeOf<TestApi>()
expectTypeOf(test.failing).toEqualTypeOf<TestApi>()
// @ts-expect-error `sequential` was removed in Vitest 5.0 and never existed in the neutral API
void test.sequential

// `.each` spreads tuple rows with literal types; object rows are one argument.
test.each([
  [1, 'a'],
  [2, 'b'],
] as const)('row %s', (n, s) => {
  expectTypeOf(n).toEqualTypeOf<1 | 2>()
  expectTypeOf(s).toEqualTypeOf<'a' | 'b'>()
})
test.each([{ user: 'ann' }])('$user', (row) => {
  expectTypeOf(row).toEqualTypeOf<{ readonly user: 'ann' }>()
})
// `.for` passes the row unspread and the context second.
test.for([[1, 2]] as const)('sum', (row, ctx) => {
  expectTypeOf(row).toEqualTypeOf<readonly [1, 2]>()
  expectTypeOf(ctx).toEqualTypeOf<TestContext>()
})
// A tagged-template table gives object rows.
test.each`
  a    | b
  ${1} | ${2}
`('table', (row) => {
  expectTypeOf(row).toEqualTypeOf<Readonly<Record<string, unknown>>>()
})

// Describes: a body, options second, the same modifiers.
describe('block', () => undefined)
describe('options', { timeout: 100, concurrent: true }, () => undefined)
// A number third is the timeout the describe's tests inherit (Vitest).
describe('timeout', () => undefined, 100)
// @ts-expect-error the timeout is a number of ms
describe('bad timeout', () => undefined, '100')
describe.each([['x']] as const)('each %s', (x) => {
  expectTypeOf(x).toEqualTypeOf<'x'>()
})
// @ts-expect-error `fails` is a test modifier, not a describe one
void describe.fails

// Hooks: suite hooks get the suite task, each-hooks the context and the test's suite.
beforeAll((suite) => {
  expectTypeOf(suite).toEqualTypeOf<HookSuite>()
})
beforeEach((ctx, suite) => {
  expectTypeOf(ctx).toEqualTypeOf<TestContext>()
  expectTypeOf(suite).toEqualTypeOf<HookSuite>()
})
aroundEach(async (runTest, ctx, suite) => {
  expectTypeOf(runTest).toEqualTypeOf<() => Promise<void>>()
  expectTypeOf(ctx).toEqualTypeOf<TestContext>()
  expectTypeOf(suite).toEqualTypeOf<HookSuite>()
  await runTest()
})
onTestFinished((ctx) => {
  expectTypeOf(ctx).toEqualTypeOf<TestContext>()
})
// @ts-expect-error a hook takes a function
beforeEach('not a function')
// @ts-expect-error the hook timeout is a number of ms
beforeAll(() => undefined, '5s')

// The hook points around a test attempt (T5.8), and the process listeners (T5.11).
expectTypeOf(runtime.onBeforeTryTask).parameters.toEqualTypeOf<[listener: TryTaskListener]>()
expectTypeOf(runtime.onAfterTryTask).returns.toEqualTypeOf<() => void>()
expectTypeOf(runtime.captureProcessErrors).returns.toEqualTypeOf<() => void>()
expectTypeOf(runtime.captureProcessErrors).parameters.toEqualTypeOf<
  [target?: ProcessLike | undefined]
>()
expectTypeOf<TryTaskInfo>().toEqualTypeOf<{
  readonly test: TestTask
  readonly ctx: TestContext
  readonly attempt: number
  readonly repeat: number
  readonly failed: boolean
  fail(error: unknown): void
}>()
runtime.onBeforeTryTask((info) => {
  expectTypeOf(info).toEqualTypeOf<TryTaskInfo>()
})
runtime.onAfterTryTask(async (info) => {
  if (info.failed) await Promise.resolve()
})
expectTypeOf(runtime.onAttemptEnd).parameters.toEqualTypeOf<[listener: TryTaskListener]>()
expectTypeOf(runtime.onAttemptEnd).returns.toEqualTypeOf<() => void>()
// @ts-expect-error a listener takes the attempt's info, not a string
runtime.onAttemptEnd((_info: string) => undefined)
// @ts-expect-error a listener is a function
runtime.onBeforeTryTask('not a function')
// @ts-expect-error a listener takes the attempt's info, not a number
runtime.onAfterTryTask((_info: number) => undefined)
// @ts-expect-error the process stand-in needs `on` and `removeListener`
runtime.captureProcessErrors({})

// The context: `skip` has both of Vitest's forms, `annotate` takes a message and a kind.
declare const ctx: TestContext
expectTypeOf(ctx.skip('note')).toBeNever()
expectTypeOf(ctx.skip(true, 'note')).toBeVoid()
expectTypeOf(ctx.annotate).returns.toEqualTypeOf<Promise<void>>()
// @ts-expect-error the condition is a boolean
ctx.skip(1, 'note')
// @ts-expect-error the message is a string
void ctx.annotate(1)
