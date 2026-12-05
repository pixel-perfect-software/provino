// Error classes and `serializeError` (Track 5 §Module boundaries → `errors/`). Messages that differ
// between Jest and Vitest are not reproduced here; the dialects own exact text (T5.7, B14).
import type { JsonValue, SerializedError } from '@provino/types'

/**
 * Stable codes for `CoreError`.
 * @public
 */
export type CoreErrorCode =
  /** A task tree feature a later task builds (named in the message). */
  | 'CORE_NOT_IMPLEMENTED'
  /** A `describe` callback returned a promise and the policy forbids it (`asyncDescribe: 'throw'`). */
  | 'CORE_ASYNC_DESCRIBE'
  /** A `describe` callback returned a value (`collect.describeReturnValue: 'error'`). */
  | 'CORE_DESCRIBE_RETURN_VALUE'
  /** A test declared without a function (`missingTestFn: 'throw'`), or one that runs without one. */
  | 'CORE_MISSING_TEST_FN'
  /** An invalid `.each` table's one failing test (`collect.eachTableError: 'failing-test'`). */
  | 'CORE_INVALID_EACH_TABLE'
  /** `test.todo(name, fn)` where the policy forbids a body (`collect.todoWithFn: 'throw'`). */
  | 'CORE_TODO_WITH_FN'
  /** `describe`, `test` or a hook called inside a running test (`collect.nestedInTest`). */
  | 'CORE_NESTED_REGISTRATION'
  /** A test or hook registered after collection ended. */
  | 'CORE_LATE_REGISTRATION'
  /** A describe with no tests (`collect.emptyDescribe`). */
  | 'CORE_EMPTY_DESCRIBE'
  /** `.only` used where the policy forbids it (`allowOnly: 'not-in-ci'` on CI). */
  | 'CORE_ONLY_NOT_ALLOWED'
  /** A test or hook ran past its timeout. */
  | 'CORE_TIMEOUT'
  /** A test function returned a value that isn't a promise (`nonPromiseReturn: 'fail'`). */
  | 'CORE_NON_PROMISE_RETURN'
  /** A `.failing`/`.fails` test passed. */
  | 'CORE_EXPECTED_FAILURE'
  /** `onTestFinished`/`onTestFailed` called outside a test, or inside one of those callbacks. */
  | 'CORE_TEST_CALLBACK_CONTEXT'
  /** An argument of the wrong shape (a non-function hook, options in the third position, a `retry` option that isn't a number or a `{ count, delay, condition }` object of numbers and a `RegExp` or function, a `testNamePattern` that isn't a regular expression, …). */
  | 'CORE_INVALID_ARGUMENT'
  /** `runFile` called while another file of the same runtime is collecting or running. */
  | 'CORE_BUSY'
  /** The file was cancelled (`RunFileOptions.signal` aborted): the running test's signal is aborted with it. */
  | 'CORE_CANCELLED'
  /** A function that reads definitions has a first parameter they can't be read from (T5.9). */
  | 'CORE_DEFINITION_PARSE'
  /** A definition can't be built from what it reads: a cycle, a narrower or unknown scope, a missing key. */
  | 'CORE_DEFINITION_DEPENDENCY'
  /** Definitions read where there is no context to read them from (a plain suite hook). */
  | 'CORE_DEFINITION_ACCESS'

/**
 * An error raised by `@provino/core`, with a stable code.
 * @public
 */
export class CoreError extends Error {
  override readonly name: string = 'CoreError'
  readonly code: CoreErrorCode

  constructor(code: CoreErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}

/**
 * An `aroundEach`/`aroundAll` hook returned without calling its inner function, or timed out in its
 * setup phase (Vitest 5.0's meaning). An error the hook throws itself is reported as it is.
 * @public
 */
export class AroundHookSetupError extends Error {
  override readonly name: string = 'AroundHookSetupError'
}

/**
 * An `aroundEach`/`aroundAll` hook timed out after its inner function returned (Vitest 5.0's
 * meaning). An error the hook throws itself is reported as it is.
 * @public
 */
export class AroundHookTeardownError extends Error {
  override readonly name: string = 'AroundHookTeardownError'
}

/**
 * An `aroundEach`/`aroundAll` hook called its inner function more than once.
 * @public
 */
export class AroundHookMultipleCallsError extends Error {
  override readonly name: string = 'AroundHookMultipleCallsError'
}

const MAX_DEPTH = 8
/**
 * The most errors one value serializes to. An error reached twice is written without its cause and
 * errors, but a getter can hand out fresh errors on every read, which only a budget stops.
 */
const MAX_ERRORS = 1000

/**
 * The longest `details` JSON that crosses (UTF-16 units: about 64 KiB of ASCII). `matcherResult`
 * holds the whole `actual` and `expected` of a failed assertion, so a test that compares two huge
 * values would clone megabytes to the coordinator on every failure, for a field only `--json`
 * reads. 64 KiB holds any ordinary assertion (the failure message, which is what people read,
 * truncates far earlier) and keeps the field bounded; past it `details` is left out and Jest's
 * `failureDetails[i]` reads `{}`.
 */
const MAX_DETAILS_LENGTH = 64 * 1024

/** One `serializeError` call's walk: the errors already expanded and the budget used. */
interface Walk {
  readonly seen: Set<object>
  count: number
}

/**
 * Turns anything thrown into plain, clone-safe data: name, message, stack, `code`, the `cause`
 * chain and an aggregate's errors (anything error-like with an `errors` array, so an
 * `AggregateError` from another realm counts), and the `name` and `pass` of a failed assertion's
 * `matcherResult`. A non-error value becomes an error whose message is
 * its string form. Never throws: a field that can't be read (a throwing getter, a revoked proxy)
 * is left out.
 * @public
 */
export function serializeError(value: unknown): SerializedError {
  const serialized = serialize(value, 0, { seen: new Set(), count: 0 })
  const details = detailsOf(value)
  if (details === undefined) return serialized
  const enumerable = enumerableFieldsOf(value)
  return {
    ...serialized,
    details,
    ...(enumerable.length === 0 ? {} : { enumerableFields: enumerable }),
  }
}

/** Which of `name`, `message` and `stack` are own enumerable properties of the thrown value. */
function enumerableFieldsOf(value: unknown): ('name' | 'message' | 'stack')[] {
  if (typeof value !== 'object' || value === null) return []
  const fields: ('name' | 'message' | 'stack')[] = []
  for (const key of ['name', 'message', 'stack'] as const) {
    try {
      if (Object.prototype.propertyIsEnumerable.call(value, key)) fields.push(key)
    } catch {
      // A proxy that throws: not one.
    }
  }
  return fields
}

/**
 * The JSON of what was thrown, as Jest's `failureDetails[i]` has it in its `--json` output
 * (`jest-circus` `_getError` then `JSON.stringify`): an error-like value (a string `stack` or a
 * truthy `message`) is its own enumerable properties, which is where an assertion error's
 * `matcherResult` lives (`actual`, `expected`, `message`, `name`, `pass`); anything else is
 * wrapped in a fresh error that has none. A `bigint` reads as its literal (`1n`), as
 * `serializeToJSON` renders it. Left out (`undefined`) when the JSON is `{}`, which a reader takes
 * for the default, and when it can't be made (a cyclic value, a throwing getter).
 */
function detailsOf(value: unknown): JsonValue | undefined {
  try {
    if (!isErrorShaped(value)) return undefined
    const json = JSON.stringify(value, (_key, inner: unknown) =>
      typeof inner === 'bigint' ? `${inner}n` : inner,
    )
    if (json === undefined || json === '{}' || json.length > MAX_DETAILS_LENGTH) return undefined
    return JSON.parse(json) as JsonValue
  } catch {
    return undefined
  }
}

/** Jest's `_getError` test: `typeof error.stack === 'string' || error.message`. */
function isErrorShaped(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false
  return typeof read(value, 'stack') === 'string' || Boolean(read(value, 'message'))
}

function serialize(value: unknown, depth: number, walk: Walk): SerializedError {
  walk.count++
  if (!isErrorLike(value)) {
    // Only the thrown value itself is handed on as it is; a cause or an aggregate's entry that is
    // no error is its string form (`toErrorOrStack` prints `thrown: …` for it).
    if (depth === 0) return fieldsOfMessageOrStack(value) ?? describeValue(value)
    return { ...describeValue(value), valueKind: typeof value === 'string' ? 'string' : 'other' }
  }
  const own = ownFields(value)
  if (depth >= MAX_DEPTH || walk.seen.has(value)) return own
  walk.seen.add(value)
  const cause = read(value, 'cause')
  const errors = aggregated(value)
  return {
    ...own,
    ...(cause === undefined ? {} : { cause: serialize(cause, depth + 1, walk) }),
    ...(errors === undefined ? {} : { errors: serializeAll(errors, depth + 1, walk) }),
  }
}

/** A value that is no error, as an error whose message is its string form. */
function describeValue(value: unknown): SerializedError {
  return { name: 'Error', message: describe(value) }
}

/**
 * An object that is no error and has only a string `stack`, a non-empty string `message`, or both
 * of one kind (`throw { stack }`, `throw { message }`): what it holds, not its string form
 * (`[object Object]`), is what a failure says of it. These are the values jest-circus's
 * `_getError` (utils.ts L434-L451) hands on as they are (a string `stack` or a truthy `message`),
 * and `flattenErrorStack` (jest-message-util index.ts L504-L544) reads their fields. A value with neither, or with a `message` that is not
 * a string (Jest fails the whole file on a number), has its string form, as before; so has one
 * whose fields can't be read.
 */
function fieldsOfMessageOrStack(value: unknown): SerializedError | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const message = read(value, 'message')
  const stack = read(value, 'stack')
  const hasMessage = typeof message === 'string' && message !== ''
  const hasStack = typeof stack === 'string'
  if (!hasMessage && !hasStack) return undefined
  return {
    name: 'Error',
    message: hasMessage ? message : '',
    ...(hasStack ? { stack } : {}),
  }
}

function serializeAll(errors: readonly unknown[], depth: number, walk: Walk): SerializedError[] {
  const serialized: SerializedError[] = []
  for (const error of errors) {
    if (walk.count >= MAX_ERRORS) break
    serialized.push(serialize(error, depth, walk))
  }
  return serialized
}

function ownFields(value: object): SerializedError {
  const name = read(value, 'name')
  const message = read(value, 'message')
  // A throwing `prepareStackTrace` makes `.stack` throw: the stack is then unknown, which is what
  // the field's absence says.
  const stack = read(value, 'stack')
  const code = read(value, 'code')
  // The diff a dialect's failure carries as text (Vitest's), kept for the reporters.
  const diff = read(value, 'diff')
  const matcherResult = matcherResultOf(value)
  return {
    name: typeof name === 'string' ? name : 'Error',
    message: typeof message === 'string' ? message : describe(message),
    ...(typeof stack === 'string' ? { stack } : {}),
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof diff === 'string' ? { diff } : {}),
    ...(matcherResult === undefined ? {} : { matcherResult }),
  }
}

/**
 * The `name` and `pass` of the `matcherResult` a failed assertion carries (Jest's
 * `failureDetails[i].matcherResult`), or `undefined` when the error has none or its fields aren't
 * a string and a boolean. The rest of the result can hold any value, so it stays behind.
 */
function matcherResultOf(value: object): SerializedError['matcherResult'] {
  const result = read(value, 'matcherResult')
  if (typeof result !== 'object' || result === null) return undefined
  const name = read(result, 'name')
  const pass = read(result, 'pass')
  return typeof name === 'string' && typeof pass === 'boolean' ? { name, pass } : undefined
}

/**
 * An aggregate's errors, copied into a plain array (up to the budget) so a getter or proxy is read
 * once, and `undefined` when they can't be read.
 */
function aggregated(value: object): readonly unknown[] | undefined {
  try {
    const errors = (value as { errors?: unknown }).errors
    if (!Array.isArray(errors)) return undefined
    const length = Math.min(errors.length, MAX_ERRORS)
    return Array.from({ length }, (_, index): unknown => errors[index])
  } catch {
    return undefined
  }
}

/** One property, or `undefined` when reading it throws (a getter, a proxy trap, a revoked proxy). */
function read(value: object, key: string): unknown {
  try {
    return (value as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

function isErrorLike(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false
  try {
    return value instanceof Error || ('message' in value && 'stack' in value)
  } catch {
    return false
  }
}

const FORMATS: ReadonlyArray<(value: unknown) => string> = [
  String,
  (value) => Object.prototype.toString.call(value),
]

function describe(value: unknown): string {
  if (typeof value === 'string') return value
  for (const format of FORMATS) {
    try {
      return format(value)
    } catch {
      // `String` throws for an object with no `toString`, both for a revoked proxy.
    }
  }
  return `[${typeof value}]`
}
