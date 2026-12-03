/**
 * The `lazy` slice, read by `@provino/lazy`.
 * @public
 */
export interface LazyPolicy {
  // research: track-01 L197
  /** Reading a test-scoped lazy variable in `beforeAll`. Jest: `error`. Vitest: `error`. */
  readonly readInBeforeAll: 'error' | 'allow'
}
