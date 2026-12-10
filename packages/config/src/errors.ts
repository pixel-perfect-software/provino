/**
 * Stable codes for config errors, so callers and tests assert on the code, not the text.
 *
 * - `CONFIG_LOAD_FAILED`: the file couldn't be imported, its function threw, or a dialect's
 *   `detect` or a policy behaviour couldn't run. `cause` is the underlying error.
 * - `CONFIG_INVALID`: the file's default export, or a key in it, has the wrong shape or value.
 * - `CONFIG_UNKNOWN_DIALECT`: `dialect` names a dialect that isn't known.
 * - `CONFIG_DIALECT_TIE`: several dialects tie for the best `detect` score.
 * - `CONFIG_UNKNOWN_ENVIRONMENT`: the environment has no entry in the table the caller gave.
 * - `CONFIG_UNSUPPORTED`: a key that isn't wired yet (`plugins`, `alsoServe`), or the isolation
 *   tier `realm` with an environment that runs in the worker's realm only.
 * - `CONFIG_UNKNOWN_KEY`: a key no project reads and no listed dialect or plugin owns; the message
 *   names the nearest known key.
 * - `CONFIG_BAD_DIALECT_OPTIONS`: the dialect's options failed its schema, or its policy factory threw.
 * @public
 */
export type ConfigErrorCode =
  | 'CONFIG_LOAD_FAILED'
  | 'CONFIG_INVALID'
  | 'CONFIG_UNKNOWN_DIALECT'
  | 'CONFIG_DIALECT_TIE'
  | 'CONFIG_UNKNOWN_ENVIRONMENT'
  | 'CONFIG_UNSUPPORTED'
  | 'CONFIG_UNKNOWN_KEY'
  | 'CONFIG_BAD_DIALECT_OPTIONS'

/**
 * One problem a dialect's options schema reported: where it is (`a.b.0`, empty for the options
 * as a whole) and what is wrong.
 * @public
 */
export interface ConfigIssue {
  readonly path: string
  readonly message: string
}

/**
 * One issue as the line a message lists it on: `  path: message`, with `(options)` for the
 * options as a whole.
 * @public
 */
export function formatConfigIssue(issue: ConfigIssue): string {
  return `  ${issue.path === '' ? '(options)' : issue.path}: ${issue.message}`
}

/**
 * A config error with a stable code. `issues` is set for `CONFIG_BAD_DIALECT_OPTIONS` when the
 * dialect's schema rejected the options; `cause` holds the underlying error where there is one.
 * @public
 */
export class ConfigError extends Error {
  override readonly name = 'ConfigError'
  readonly code: ConfigErrorCode
  readonly issues: readonly ConfigIssue[]
  /**
   * What the error is about, as data: the dialect `CONFIG_UNKNOWN_DIALECT` was asked for, or the
   * top-level key `CONFIG_UNKNOWN_KEY` refused. A caller that supplies dialects lazily reads it to
   * tell "not installed" from a typo without parsing the message.
   */
  readonly subject: string | undefined

  constructor(
    code: ConfigErrorCode,
    message: string,
    options?: {
      readonly cause?: unknown
      readonly issues?: readonly ConfigIssue[]
      readonly subject?: string
    },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
    this.issues = options?.issues ?? []
    this.subject = options?.subject
  }
}
