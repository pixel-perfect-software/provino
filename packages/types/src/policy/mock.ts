/**
 * A step of the mock cleanup that runs between tests.
 * @public
 */
export type MockCleanupStep = 'clear' | 'reset' | 'restore' | 'unstubEnvs' | 'unstubGlobals'

/**
 * Error texts a mock engine prints, by message code. The mock engine defines the codes.
 * @public
 */
export interface MockMessages {
  readonly [code: string]: string
}

/**
 * The `mock` slice, read by `@provino/mock`: mock functions, spies and cleanup.
 * @public
 */
export interface MockPolicy {
  // research: track-01 L198, track-04 L256
  /**
   * What `mockReset` restores the implementation to. Jest: `empty`. Vitest: `original-impl`.
   */
  readonly resetTo: 'empty' | 'original-impl'
  // research: track-01 L199, track-04 L253
  /** Default mock name. Jest: `'jest.fn()'`. Vitest: `'vi.fn()'`. */
  readonly defaultName: string
  // research: track-01 L200, track-04 L275
  /**
   * Cleanup between tests: the order of the steps, and which run by default.
   * Jest: order clear, reset, restore; all `false`.
   * Vitest: order restore, reset, clear, unstubEnvs, unstubGlobals; `clear` `true`, the rest `false`.
   */
  readonly between: {
    readonly order: readonly MockCleanupStep[]
    readonly clear: boolean
    readonly reset: boolean
    readonly restore: boolean
    readonly unstubEnvs: boolean
    readonly unstubGlobals: boolean
  }
  // research: track-01 L201, track-04 L261
  /**
   * The prototype of a mocked class's instances.
   * Jest: `own`. Vitest: `chain-to-impl`.
   */
  readonly classMockPrototype: 'own' | 'chain-to-impl'
  // research: track-04 L254
  /** Whether a spy is named after the spied method. Jest: `false`. Vitest: `true`. */
  readonly spyNameFromMethod: boolean
  // research: track-04 L255
  /** The mock function's own `name`. Jest: `mockConstructor`. Vitest: `impl-or-Mock`. */
  readonly functionName: 'mockConstructor' | 'impl-or-Mock'
  // research: track-04 L257 B14 records the values.
  /** What `new mock()` does. Values are not recorded yet. */
  readonly newCall: 'apply' | 'construct'
  // research: track-04 L258
  /** Whether `mockReturnValue`-style shorthands throw when the mock is called with `new`. Jest: `false`. Vitest: `true`. */
  readonly valueShorthandsThrowOnNew: boolean
  // research: track-04 L259
  /** Whether `fn(mock)` returns the same mock. Jest: `false`. Vitest: `true`. */
  readonly fnOfMockReturnsSame: boolean
  // research: track-04 L260
  /** Whether a mock copies its implementation's static properties. Jest: `false`. Vitest: `true`. */
  readonly copyStaticProps: boolean
  // research: track-04 L262
  /** Whether `mock.settledResults` exists. Jest: `false`. Vitest: `true`. */
  readonly settledResults: boolean
  // research: track-04 L263
  /** When `mock.lastCall` exists as a key. Jest: `after-first-call`. Vitest: `always`. */
  readonly lastCallKey: 'after-first-call' | 'always'
  // research: track-04 L264
  /** Whether `mockClear` replaces the `mock` state object rather than emptying it. Jest: `true`. Vitest: `false`. */
  readonly clearReplacesStateObject: boolean
  // research: track-04 L265
  /** Whether the `mock` property is writable. Jest: `true`. Vitest: `false`. */
  readonly mockPropertyWritable: boolean
  // research: track-04 L266
  /** Whether `withImplementation` returns the mock. Jest: `false`. Vitest: `true`. */
  readonly withImplementationReturnsMock: boolean
  // research: track-04 L267
  /** Whether `getMockImplementation` prefers a pending `mockImplementationOnce`. Jest: `false`. Vitest: `true`. */
  readonly getImplPrefersOnce: boolean
  // research: track-04 L268
  /** Whether a spy reports its bridging implementation. Jest: `true`. Vitest: `false`. */
  readonly spyReportsBridgeImpl: boolean
  // research: track-04 L269
  /** Whether `isMockFunction` accepts objects. Jest: `true`. Vitest: `false`. */
  readonly isMockAcceptsObjects: boolean
  // research: track-04 L270
  /** How `spyOn` installs a spy. Jest: `assign`. Vitest: `define`. */
  readonly spyInstall: 'assign' | 'define'
  // research: track-04 L271
  /** Error texts per message code. */
  readonly messages: MockMessages
}
