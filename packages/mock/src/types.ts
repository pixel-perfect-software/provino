// The first-cut public types (B13a Gap 10): `fn` and `spyOn` inference and misuse, and the
// `Mocked*` types (B28). T4.5 ports upstream's assertions and adds `JestMock` and the second view.

/**
 * A function of unknown shape, the default target of a mock.
 * @public
 */
export type UnknownFunction = (...args: unknown[]) => unknown

/**
 * Any function. Parameters are `never[]` so that every function type is assignable to it.
 * @public
 */
export type FunctionLike = (...args: never[]) => unknown

/**
 * Any class.
 * @public
 */
export type ClassLike = abstract new (...args: never[]) => unknown

/**
 * What a mock can stand in for.
 * @public
 */
export type MockTarget = FunctionLike | ClassLike

/**
 * The arguments of a target's call or construction.
 * @public
 */
export type MockParameters<T extends MockTarget> = T extends (...args: infer P) => unknown
  ? P
  : T extends abstract new (
        ...args: infer P
      ) => unknown
    ? P
    : never

/**
 * What a target's call returns, or the instance its construction makes.
 * @public
 */
export type MockReturn<T extends MockTarget> = T extends (...args: never[]) => infer R
  ? R
  : T extends abstract new (
        ...args: never[]
      ) => infer R
    ? R
    : never

/**
 * What a mock's implementation methods accept: the target itself, generics and `this` included.
 * An overloaded function is taken as its last overload, the one its call signature and
 * `MockParameters` already read, so its mock is given one implementation rather than one per
 * overload.
 * @public
 */
export type MockImplementation<T extends MockTarget> =
  IsOverloaded<T> extends true ? (...args: MockParameters<T>) => MockReturn<T> : T

/**
 * Whether a function has more than one call signature. Inferring from a two-signature pattern
 * reads the last two overloads, or the one signature twice.
 */
type IsOverloaded<T> = T extends {
  (...args: infer A1): infer R1
  (...args: infer A2): infer R2
}
  ? Same<[A1, R1], [A2, R2]> extends true
    ? false
    : true
  : false

/** Whether `A` and `B` are exactly the same type. */
type Same<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false

/**
 * One entry of `mock.results`. `incomplete` is a call still running.
 * @public
 */
export type MockResult<R> =
  | { type: 'return'; value: R }
  | { type: 'throw'; value: unknown }
  | { type: 'incomplete'; value: undefined }

/**
 * One entry of `mock.settledResults`, on the policies that have it.
 * @public
 */
export type MockSettledResult<R> =
  | { type: 'fulfilled'; value: Awaited<R> }
  | { type: 'rejected'; value: unknown }
  | { type: 'incomplete'; value: undefined }

/**
 * What `fn.mock` holds. `lastCall` and `settledResults` exist per policy.
 * @public
 */
export interface MockState<T extends MockTarget = UnknownFunction> {
  /** The arguments of each call, oldest first. */
  calls: Array<MockParameters<T>>
  /** The `this` of each call, oldest first. */
  contexts: unknown[]
  /** The instance each call made, oldest first. */
  instances: Array<MockReturn<T>>
  /** A number for each call that rises across every mock in the file, so calls of different mocks can be put in order. The first is 1. */
  invocationCallOrder: number[]
  /** The outcome of each call: what it returned, what it threw, or `incomplete` while it still runs. */
  results: Array<MockResult<MockReturn<T>>>
  /** The settled outcome of each call whose result was a promise. Present only under dialects that record it. */
  settledResults?: Array<MockSettledResult<MockReturn<T>>>
  /** The arguments of the most recent call. Present only under dialects that expose it. */
  lastCall?: MockParameters<T> | undefined
}

/**
 * The methods every mock has, under every policy (Track 4 L228): a policy changes defaults and
 * return values, never whether a method exists.
 * @public
 */
export interface MockInstance<T extends MockTarget = UnknownFunction> {
  /** What the mock recorded: calls, results and instances. */
  readonly mock: MockState<T>
  /** Always `true`; libraries look for it to recognise a mock. */
  readonly _isMockFunction: true
  /** Returns the name set with `mockName`. */
  getMockName(): string
  /** Sets the name shown in assertion messages. */
  mockName(name: string): this
  /** Returns the implementation set with `mockImplementation`, if any. */
  getMockImplementation(): MockImplementation<T> | undefined
  /** Clears the recorded calls and results and keeps the implementation. */
  mockClear(): this
  /** Clears the recorded state and drops the implementations. What the mock then does depends on the project's dialect. */
  mockReset(): this
  /** Resets the mock and, for a spy, puts the original method back. */
  mockRestore(): void
  /** Sets what the mock does when called. */
  mockImplementation(implementation: MockImplementation<T>): this
  /** Sets what the mock does for the next call only; later calls fall back to the implementation. */
  mockImplementationOnce(implementation: MockImplementation<T>): this
  /** Runs `callback` with `implementation` in place, then puts the earlier one back; a promise from `callback` is awaited first. */
  withImplementation(
    implementation: MockImplementation<T>,
    callback: () => Promise<unknown>,
  ): Promise<this | undefined>
  /** Runs `callback` with `implementation` in place, then puts the earlier one back; a promise from `callback` is awaited first. */
  withImplementation(
    implementation: MockImplementation<T>,
    callback: () => unknown,
  ): this | undefined
  /** Makes the mock return its `this`. */
  mockReturnThis(): this
  /** Makes the mock return `value`. */
  mockReturnValue(value: MockReturn<T>): this
  /** Makes the next call return `value`. */
  mockReturnValueOnce(value: MockReturn<T>): this
  /** Makes the mock return a promise that resolves to `value`. */
  mockResolvedValue(value: Awaited<MockReturn<T>>): this
  /** Makes the next call return a promise that resolves to `value`. */
  mockResolvedValueOnce(value: Awaited<MockReturn<T>>): this
  /** Makes the mock return a promise that rejects with `value`. */
  mockRejectedValue(value: unknown): this
  /** Makes the next call return a promise that rejects with `value`. */
  mockRejectedValueOnce(value: unknown): this
  /** Makes the mock throw `value`. */
  mockThrow(value: unknown): this
  /** Makes the next call throw `value`. */
  mockThrowOnce(value: unknown): this
  /** A sub-mock that answers the calls whose arguments equal these. */
  whenCalledWith(...args: unknown[]): Mock<T>
  /** Does what `mockRestore` does, so a mock declared with `using` is restored at the end of its scope. */
  [Symbol.dispose](): void
}

/**
 * A mock function: callable and constructable like its target, plus the mock methods.
 * @public
 */
export interface Mock<T extends MockTarget = UnknownFunction> extends MockInstance<T> {
  /** Calls the mock. */
  (...args: MockParameters<T>): MockReturn<T>
  /** Constructs through the mock. */
  new (...args: MockParameters<T>): MockReturn<T>
}

/**
 * What `createMockFn` builds a mock from. Every option is one a later builder needs: `impl` for
 * `fn(impl)`, `spy`, `original` and `restore` for spies, `name`, `length` and `fallback` for
 * automock and factories (B13b).
 * @public
 */
export interface CreateMockOptions<T extends MockTarget = UnknownFunction> {
  /** The implementation, as in `fn(impl)`. Under `resetTo: 'original-impl'`, `mockReset` returns to it. */
  readonly impl?: T | undefined
  /** The function's own `name`. Any string; a caller that needs an identifier sanitizes it first. */
  readonly name?: string | undefined
  /** The function's own `length`. Defaults to the implementation's. */
  readonly length?: number | undefined
  /**
   * What a call runs when the mock has no implementation, surviving `mockReset`. jest-mock's
   * `_protoImpl`: automocked instance methods fall through to their prototype's mock.
   */
  readonly fallback?: FunctionLike | undefined
  /** This mock is a spy: `spyNameFromMethod` and `spyReportsBridgeImpl` apply to it. */
  readonly spy?: boolean | undefined
  /** The spied function. A call runs it while the spy has no implementation of its own. */
  readonly original?: FunctionLike | undefined
  /** What `mockRestore` undoes after resetting. `restoreAll` needs its own restorer: `addRestorer`. */
  readonly restore?: (() => void) | undefined
}

/**
 * A property `replaceProperty` replaced.
 * @public
 */
export interface Replaced<V = unknown> {
  /** Sets another value; the original is still what `restore` puts back. */
  replaceValue(value: V): Replaced<V>
  /** Puts the original value back. */
  restore(): void
}

/**
 * The environment and global stubs. Every method returns the same value, so calls chain.
 * @public
 */
export interface Stubs {
  /** Sets a variable, or deletes it for `undefined`. Anything else becomes a string. */
  stubEnv(name: string, value: string | undefined): Stubs
  /** Defines a global as a plain writable value. */
  stubGlobal(name: PropertyKey, value: unknown): Stubs
  /** Puts back every variable stubbed since the last call. */
  unstubAllEnvs(): Stubs
  /** Puts back every global stubbed since the last call. */
  unstubAllGlobals(): Stubs
}

/**
 * The keys of `T` whose values are functions or classes, which is what `spyOn` accepts without an
 * access type.
 * @public
 */
export type SpyableKeys<T> = {
  [K in keyof T]-?: Required<T>[K] extends MockTarget ? K : never
}[keyof T]

/**
 * What `spyOn(object, key)` returns.
 * @public
 */
export type SpiedMethod<V> = V extends MockTarget ? Mock<V> : never

/**
 * What `spyOn(object, key, 'get')` returns.
 * @public
 */
export type SpiedGetter<V> = Mock<() => V>

/**
 * What `spyOn(object, key, 'set')` returns.
 * @public
 */
export type SpiedSetter<V> = Mock<(value: V) => void>

/**
 * A function `T` after `mocked(value)`: it keeps its own call signature and members, and gains the
 * mock methods.
 * @public
 */
export type MockedFunction<T extends FunctionLike> = Mock<T> & { [K in keyof T]: T[K] }

/**
 * A class `T` after `mocked(value)`: construction makes a `Mocked` instance, its statics are
 * mocked, and its prototype's methods are mocked too.
 * @public
 */
export type MockedClass<T extends ClassLike> = MockInstance<
  (...args: ConstructorParameters<T>) => Mocked<InstanceType<T>>
> &
  MockedObject<T>

/**
 * An object `T` after `mocked(value)`, mapped deeply (the neutral `automockShape: 'deep'`): each
 * class member is a `MockedClass`, each function a `MockedFunction`, each object member a
 * `MockedObject`, and any other value stays as it is.
 * @public
 */
export type MockedObject<T extends object> = {
  [K in keyof T]: T[K] extends ClassLike
    ? MockedClass<T[K]>
    : T[K] extends FunctionLike
      ? MockedFunction<T[K]>
      : T[K] extends object
        ? MockedObject<T[K]>
        : T[K]
} & T

/**
 * What `mocked(value)` returns for a `value` of type `T`: a class, a function or an object with
 * the mock methods typed in, and any other value as it is. The value itself is unchanged.
 * @public
 */
export type Mocked<T> = T extends ClassLike
  ? MockedClass<T>
  : T extends FunctionLike
    ? MockedFunction<T>
    : T extends object
      ? MockedObject<T>
      : T
