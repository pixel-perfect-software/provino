// The public API of @provino/dialect-vitest/results (B25g): the junit and github-actions reporters,
// the printed error and the custom-reporter host.

import {
  createVitestGitHubActions,
  createVitestJUnit,
  createVitestReporterHost,
  printVitestError,
  type VitestJUnit,
  type VitestJUnitOptions,
  type VitestPrintedError,
  type VitestReporterHostError,
  type VitestReporterHostErrorCode,
  type VitestTestResult,
} from '@provino/dialect-vitest/results'
import type { Reporter, SerializedError } from '@provino/types'
import { expectTypeOf } from 'expect-type'

expectTypeOf(createVitestJUnit({ roots: ['/r'], root: '/r' })).toEqualTypeOf<VitestJUnit>()
expectTypeOf<VitestJUnit['xml']>().returns.toEqualTypeOf<string>()
expectTypeOf<VitestJUnitOptions['classnameTemplate']>().toEqualTypeOf<
  | string
  | ((vars: import('@provino/dialect-vitest/results').VitestJUnitClassnameVariables) => string)
  | undefined
>()
// @ts-expect-error: `roots` is required
createVitestJUnit({ root: '/r' })
// @ts-expect-error: `suiteName` is a string
createVitestJUnit({ roots: [], root: '/r' }, { suiteName: 1 })

expectTypeOf(
  createVitestGitHubActions({ roots: [], log: () => {}, warn: () => {}, env: {} }),
).toEqualTypeOf<Reporter>()
// @ts-expect-error: `log` is required
createVitestGitHubActions({ roots: [], warn: () => {}, env: {} })

declare const error: SerializedError
expectTypeOf(printVitestError(error, '/r')).toEqualTypeOf<VitestPrintedError>()

expectTypeOf(
  createVitestReporterHost({
    reporters: [],
    roots: [],
    config: {},
    log: () => {},
    error: () => {},
  }),
).toEqualTypeOf<Reporter>()
const hostOptions = { roots: [], config: {}, log: () => {}, error: () => {} }
// @ts-expect-error: a reporter is an object, not a string
createVitestReporterHost({ ...hostOptions, reporters: ['x'] })

expectTypeOf<VitestReporterHostError['code']>().toEqualTypeOf<VitestReporterHostErrorCode>()
expectTypeOf<VitestTestResult['state']>().toEqualTypeOf<
  'pending' | 'passed' | 'failed' | 'skipped'
>()
// @ts-expect-error: no such state
const bad: VitestTestResult['state'] = 'queued'
void bad
