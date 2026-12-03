// Every lazy error is a `LazyError` with a stable `code`, so tests assert the code and not the text.
import type { SourceLocation } from '@provino/types'

/**
 * Where a thrown definition value keeps the chain of lazies that were being evaluated, for
 * reporters.
 * @public
 */
export const LAZY_CHAIN: unique symbol = Symbol.for('provino.lazy.chain')

/**
 * The code of a `LazyError`, written out so the API report lists every one.
 * @public
 */
export type LazyErrorCode =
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

/**
 * Every code a `LazyError` carries, in this order. The record makes a code added to
 * `LazyErrorCode` and missing here a type error.
 * @public
 */
export const LAZY_ERROR_CODES: readonly LazyErrorCode[] = Object.keys({
  LAZY_RESERVED: true,
  LAZY_DUPLICATE: true,
  LAZY_INVALID: true,
  LAZY_NOT_COLLECTING: true,
  LAZY_NO_TEST: true,
  LAZY_UNDEFINED: true,
  LAZY_SCOPE: true,
  LAZY_CYCLE: true,
  LAZY_EAGER_PENDING: true,
  LAZY_IN_CLEANUP: true,
  LAZY_BAD_CONTEXT: true,
  LAZY_READONLY: true,
  LAZY_NO_RUNTIME: true,
  LAZY_TIMEOUT: true,
} satisfies Record<LazyErrorCode, true>) as LazyErrorCode[]

/**
 * What a `LazyError` can carry besides its message.
 * @public
 */
export interface LazyErrorOptions {
  /** The definition or call the error is about (a `file:line:column` the reporter prints). */
  readonly site?: SourceLocation
  /** Every site involved, when more than one is (a cycle, a scope clash). */
  readonly sites?: readonly SourceLocation[]
  readonly cause?: unknown
}

const BRAND: symbol = Symbol.for('provino.lazy.error')

/**
 * The error every lazy failure throws. `instanceof LazyError` holds across copies of this module
 * (the umbrella's and a test file's own), because it checks a `Symbol.for` brand.
 * @public
 */
export class LazyError extends Error {
  readonly code: LazyErrorCode
  readonly site: SourceLocation | undefined
  readonly sites: readonly SourceLocation[]

  constructor(code: LazyErrorCode, message: string, options: LazyErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'LazyError'
    this.code = code
    this.site = options.site ?? options.sites?.[0]
    this.sites = options.sites ?? (options.site === undefined ? [] : [options.site])
    Object.defineProperty(this, BRAND, { value: true })
  }

  static override [Symbol.hasInstance](value: unknown): boolean {
    return typeof value === 'object' && value !== null && BRAND in value
  }
}
