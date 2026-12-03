/**
 * The codes of `ProvinoApiError`: a `provino` export used where no worker installed the API
 * (`PROVINO_NO_WORKER_API`: outside a test file Provino runs, or in a dialect's project with
 * `injectGlobals` off); a name only the native API has, used in a dialect's project
 * (`PROVINO_NATIVE_ONLY`); a module-mock call given a specifier that isn't a string
 * (`API_MOCK_SPECIFIER`) or a factory that isn't a function (`API_MOCK_FACTORY`); a factory that
 * read a binding before it was initialized (`API_MOCK_FACTORY_UNINITIALIZED`); a mock called from a
 * module isolation `none` shares between files (`API_MOCK_SHARED_MODULE`); a mock called from a test
 * file that ran under isolation `none` (`API_MOCK_ISOLATION_NONE`); `isolateModules` or
 * `isolateModulesAsync` given something other than a function (`API_ISOLATE_CALLBACK`).
 * @public
 */
export type ProvinoApiErrorCode =
  | 'PROVINO_NO_WORKER_API'
  | 'PROVINO_NATIVE_ONLY'
  | 'API_MOCK_SPECIFIER'
  | 'API_MOCK_FACTORY'
  | 'API_MOCK_FACTORY_UNINITIALIZED'
  | 'API_MOCK_SHARED_MODULE'
  | 'API_MOCK_ISOLATION_NONE'
  | 'API_ISOLATE_CALLBACK'

/**
 * A misuse of the native API, thrown where the call is made (a factory's, when it runs), and the
 * error every `provino` export throws where there is no API to forward to.
 * @public
 */
export class ProvinoApiError extends Error {
  /** Which misuse this is; stable, so a test can assert on it. */
  readonly code: ProvinoApiErrorCode

  constructor(code: ProvinoApiErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProvinoApiError'
    this.code = code
  }
}
