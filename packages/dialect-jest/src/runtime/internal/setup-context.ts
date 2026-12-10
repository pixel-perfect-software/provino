// The setup context the adapter's tests hand an environment: a file in the worker's realm, or in a
// vm context of its own. One builder for the in-process tests and the smoke's child process (no
// `provino` import here).
import type { EnvironmentRealm, EnvironmentSetupContext } from '@provino/types'

/** The context's `options` are whatever the caller's environment reads; the default is none. */
export function setupContext<O extends object = { readonly [key: string]: never }>(
  testFile = 'environment.test.js',
  options?: O,
  realm: EnvironmentRealm = 'worker',
): EnvironmentSetupContext<O> {
  return {
    options: options ?? {},
    realm,
    scope: 'file',
    testPath: `${process.cwd()}/${testFile}`,
    pragmas: {},
    console,
    signal: new AbortController().signal,
  } as unknown as EnvironmentSetupContext<O>
}
