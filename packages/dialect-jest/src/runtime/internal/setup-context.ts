// The setup context the adapter's tests hand an environment: a file in a vm context of its own (the
// realm `context`, which a Jest environment class needs), or, when named, in the worker's realm. One builder for the in-process tests and the smoke's child process (no
// `provino` import here).
import type { EnvironmentRealm, EnvironmentSetupContext } from '@provino/types'

/** The context's `options` are whatever the caller's environment reads; the default is none. */
export function setupContext<O extends object = { readonly [key: string]: never }>(
  testFile = 'environment.test.js',
  options?: O,
  realm: EnvironmentRealm = 'context',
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
