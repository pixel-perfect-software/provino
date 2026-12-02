/**
 * Stable codes for `@provino/env-happy-dom` errors, so callers and tests assert on the code, not
 * the text.
 * @public
 */
export type HappyDomEnvironmentErrorCode =
  | 'ENV_HAPPY_DOM_NOT_INSTALLED'
  | 'ENV_HAPPY_DOM_NOT_PREPARED'
  | 'ENV_HAPPY_DOM_REALM_UNSUPPORTED'

/**
 * An error from the happy-dom environment. A global it cannot restore is not an error:
 * `teardown` reports those (decision D22).
 * @public
 */
export class HappyDomEnvironmentError extends Error {
  readonly code: HappyDomEnvironmentErrorCode

  constructor(code: HappyDomEnvironmentErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'HappyDomEnvironmentError'
    this.code = code
  }
}
