// Calling user functions: the `done` callback under `firstArg: 'done-if-arity'`, generator tests
// under `allowGeneratorFns`, the `nonPromiseReturn` check for test bodies (T5.7), and the
// `new Promise` executor each call runs inside under `callFrame: 'promise-executor'` (I85).
//
// `done` follows jest-circus 30.5 `utils.ts` `callAsyncCircusFn` (L196-L312), including its
// words, which are Jest's: this path runs only under `firstArg: 'done-if-arity'`, a Jest policy.
// The values it prints go through the policy's `formatValue` (pretty-format in Jest).
import type { CorePolicy, FormatValue } from '@provino/types'
import { CoreError } from '../errors.ts'
import type { UserFn } from '../internal/model.ts'
import { isThenable } from '../internal/thenable.ts'
import { callUser } from './user-call.ts'

/** How a user function is called. */
export interface Invocation {
  readonly fn: UserFn
  /** `fn.length`, read once when the function was registered. */
  readonly arity: number
  readonly thisArg: unknown
  /** Arguments before any `done` callback (`.each` row values). */
  readonly args: readonly unknown[]
  /** Arguments used instead when the function takes no `done` (the context, the suite). */
  readonly contextArgs: readonly unknown[]
  /** Test bodies are checked against `nonPromiseReturn`; hooks may return anything. */
  readonly isTest: boolean
}

/** What a call needs from the executor besides the policy. */
export interface InvokeEnv {
  readonly policy: CorePolicy
  readonly format: FormatValue
  /** Whether the test or hook this call belongs to is over: a `done` after that is late. */
  readonly over: () => boolean
  /** Reports the error of a `done(reason)` that came after the end (`late-done`). */
  readonly late: (error: Error) => void
  /**
   * Whether a `done` settles the call's promise on the call itself (after the function returns,
   * when it was called inside it), not a microtask later: jest-circus's turns are counted from there
   * (`boundaryTurns`), so it is the turn clock's, and with no clock the promise settles as it always
   * did.
   */
  readonly settleOnCall: boolean
}

/**
 * Whether the policy gives this function a `done` callback: it declares more parameters than the
 * arguments passed before it (jest-circus: `fn.length > 0`; jest-each's wrapper: `fn.length >
 * row.length`). A generator that declares a parameter takes `done` too, and then never runs.
 */
export function takesDone(policy: CorePolicy, arity: number, argCount: number): boolean {
  return policy.firstArg === 'done-if-arity' && arity > argCount
}

/** Calls a user function; the result is its return value, or a promise for `done`. */
export function invoke(env: InvokeEnv, call: Invocation): unknown {
  const { policy } = env
  const { fn, thisArg, args, contextArgs } = call
  // `invokeWithDone` calls the function inside the executor of the promise it returns already.
  if (takesDone(policy, call.arity, args.length)) return invokeWithDone(env, call)
  // The arguments are only read, so whichever of the two is empty is passed as it is.
  const all =
    contextArgs.length === 0 ? args : args.length === 0 ? contextArgs : [...args, ...contextArgs]
  const inExecutor = policy.callFrame === 'promise-executor'
  if (policy.allowGeneratorFns && isGenerator(fn)) {
    const generator = Reflect.apply(fn, thisArg, all) as Generator
    return inExecutor ? driveInExecutors(generator) : drive(generator)
  }
  const result = inExecutor ? callUserInExecutor(fn, thisArg, all) : callUser(fn, thisArg, all)
  if (
    call.isTest &&
    policy.nonPromiseReturn === 'fail' &&
    result !== undefined &&
    !isThenable(result)
  ) {
    // jest-circus 30.5 `utils.ts` L290-L300.
    throw new CoreError(
      'CORE_NON_PROMISE_RETURN',
      `test functions can only return Promise or undefined.\nReturned value: ${env.format(result)}`,
    )
  }
  return result
}

/** jest-circus's `checkIsError`. */
function isErrorLike(value: unknown): value is Error {
  return (
    typeof value === 'object' &&
    value !== null &&
    Boolean((value as Error).message) &&
    Boolean((value as Error).stack)
  )
}

function invokeWithDone(env: InvokeEnv, call: Invocation): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let seenDone = false
    let settled = false
    let returned: unknown
    // Whether the function has returned: a `done` called inside it waits for that.
    let hasReturned = false
    const early: Array<() => void> = []
    const done = (reason?: unknown): void => {
      // The stack is taken here, before the promise tick, as jest-circus does.
      const errorAtDone = new Error()
      Error.captureStackTrace(errorAtDone, done)
      const over = settled || env.over()
      if (!over && seenDone) {
        errorAtDone.message = 'Expected done to be called once, but it was called multiple times.'
        if (reason) errorAtDone.message += ` Reason: ${env.format(reason)}`
        settled = true
        reject(errorAtDone)
        throw errorAtDone
      }
      if (!over) seenDone = true
      const finish = (): void => {
        if (returned !== undefined) {
          settled = true
          reject(
            new Error(
              `Test functions cannot both take a 'done' callback and return something. Either use a 'done' callback, or return a promise.\nReturned value: ${env.format(returned)}`,
            ),
          )
          return
        }
        let error: Error
        if (isErrorLike(reason)) {
          error = reason
        } else {
          error = errorAtDone
          error.message = `Failed: ${env.format(reason)}`
        }
        if (over && reason) {
          error.message = `Caught error after test environment was torn down\n\n${error.message}`
          env.late(error)
          return
        }
        settled = true
        if (reason) reject(error)
        else resolve()
      }
      // One tick, in case `done` was called synchronously: the function has returned by then.
      // With a turn clock (`settleOnCall`), a `done` inside the function waits for its return and
      // one after it settles the promise on the call itself, so the clock (`turns.ts`) sees the
      // function end as circus does.
      if (!env.settleOnCall) void Promise.resolve().then(finish)
      else if (hasReturned) finish()
      else early.push(finish)
    }
    // A throw here rejects the promise, as a throw in the executor of `new Promise` does.
    returned = callUser(call.fn, call.thisArg, [...call.args, done])
    hasReturned = true
    for (const finish of early) finish()
  })
}

/** `callUser` inside a `new Promise` executor (`callFrame: 'promise-executor'`). */
function callUserInExecutor(fn: UserFn, thisArg: unknown, args: readonly unknown[]): unknown {
  return callInExecutor(() => callUser(fn, thisArg, args))
}

/**
 * `drive` inside two `new Promise` executors: co, which jest-circus drives a generator with, runs
 * the first step inside its own executor, below the one jest-circus calls the test in.
 */
function driveInExecutors(generator: Generator): unknown {
  return callInExecutor(() => callInExecutor(() => drive(generator)))
}

/**
 * The `Promise` the executors are made with, taken when core loads, so a setup file that replaces
 * the global `Promise` doesn't change the frame a call runs under.
 */
const CapturedPromise: PromiseConstructor = Promise

/**
 * Runs `call` synchronously inside the executor of a `new Promise`, so the stacks it captures have
 * that frame below it, and gives back what it returned or threw, as a direct call does. The promise
 * is never settled and nothing waits on it: the call takes no extra microtask turn.
 */
function callInExecutor(call: () => unknown): unknown {
  let threw = false
  let error: unknown
  let result: unknown
  void new CapturedPromise<never>(() => {
    try {
      result = call()
    } catch (thrown) {
      threw = true
      error = thrown
    }
  })
  if (threw) throw error
  return result
}

function isGenerator(fn: UserFn): boolean {
  const tag = Object.prototype.toString.call(fn)
  return tag === '[object GeneratorFunction]' || tag === '[object AsyncGeneratorFunction]'
}

/**
 * Runs a generator to completion, awaiting each yielded value (co's semantics). Each step runs the
 * generator's own code, so it goes through `callUser`'s frame as any other user call does.
 */
async function drive(generator: Generator | AsyncGenerator): Promise<unknown> {
  const { next, throw: raise } = generator
  let step = (await callUser(next, generator, [])) as IteratorResult<unknown>
  while (step.done !== true) {
    try {
      const value: unknown = await step.value
      step = (await callUser(next, generator, [value])) as IteratorResult<unknown>
    } catch (error) {
      step = (await callUser(raise, generator, [error])) as IteratorResult<unknown>
    }
  }
  return step.value
}
