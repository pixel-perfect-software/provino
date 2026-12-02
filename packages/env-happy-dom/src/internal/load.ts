import { HappyDomEnvironmentError } from '../errors.ts'

/**
 * Imports the project's `happy-dom`. Only a missing happy-dom itself is
 * `ENV_HAPPY_DOM_NOT_INSTALLED`; any other failure (a broken install, a missing dependency of it)
 * is rethrown as it came.
 */
export async function loadHappyDom(
  importer: () => Promise<typeof import('happy-dom')> = () => import('happy-dom'),
): Promise<typeof import('happy-dom')> {
  try {
    return await importer()
  } catch (cause) {
    if (isHappyDomMissing(cause)) {
      throw new HappyDomEnvironmentError(
        'ENV_HAPPY_DOM_NOT_INSTALLED',
        "The happy-dom environment needs the 'happy-dom' package (version 21): install it as a dev dependency.",
        { cause },
      )
    }
    throw cause
  }
}

/** Node's `ERR_MODULE_NOT_FOUND` for the package `happy-dom` (not for a file or package it imports). */
function isHappyDomMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ERR_MODULE_NOT_FOUND' &&
    'message' in error &&
    typeof error.message === 'string' &&
    error.message.includes("package 'happy-dom'")
  )
}
