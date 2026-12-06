// An environment that makes its worker exit with code 9, for the worker check's exit test. The
// bootstrap exits on purpose with code 0 and a listener for `exit` changes it, so the listener has
// to be on the worker's own `process`. A test file can't reach that one: under
// `orchestrator.processObject: 'per-file'` its global `process` and the builtin `process` it
// requires are both its own copy, which the worker never emits `exit` on. This module is the
// worker's, imported outside the module system that serves the copy. It installs into
// `globalThis`, so a test using it runs a fork, never the test process.
import process from 'node:process'
import type { Environment } from '@provino/types'

/**
 * A worker-realm environment whose setup makes the worker exit with code 9.
 * @internal
 */
export const exitCodeEnvironment: Environment<'exit-code', Record<string, never>> = {
  name: 'exit-code',
  realms: ['worker'],
  setup() {
    process.once('exit', () => {
      process.exitCode = 9
    })
    return { global: globalThis, teardown() {} }
  },
}
