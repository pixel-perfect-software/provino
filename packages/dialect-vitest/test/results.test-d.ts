// The public API of @provino/dialect-vitest/results (B25g): the junit and github-actions reporters,
// their shared fold, the report file, the reporter loader and the custom-reporter host.

import {
  createVitestGitHubActions,
  createVitestJUnit,
  createVitestReporterHost,
  createVitestRunFold,
  loadVitestReporter,
  type VitestJUnitOptions,
  type VitestReporter,
  type VitestReporterHostError,
  type VitestReporterHostErrorCode,
  type VitestRunFold,
  type VitestTestResult,
  vitestReportFile,
} from '@provino/dialect-vitest/results'
import type { Reporter, SerializedError } from '@provino/types'
import { expectTypeOf } from 'expect-type'

const write = (_xml: string): void => {}
expectTypeOf(createVitestJUnit({ roots: ['/r'], root: '/r', write })).toEqualTypeOf<Reporter>()
expectTypeOf<VitestJUnitOptions['classnameTemplate']>().toEqualTypeOf<
  | string
  | ((vars: import('@provino/dialect-vitest/results').VitestJUnitClassnameVariables) => string)
  | undefined
>()
expectTypeOf<VitestJUnitOptions['outputFile']>().toEqualTypeOf<string | undefined>()
expectTypeOf<VitestJUnitOptions['stdout']>().toEqualTypeOf<boolean | undefined>()
// @ts-expect-error: `roots` is required
createVitestJUnit({ root: '/r', write })
// @ts-expect-error: `write` is required: the reporter says where the document goes only through it
createVitestJUnit({ roots: [], root: '/r' })
// @ts-expect-error: `suiteName` is a string
createVitestJUnit({ roots: [], root: '/r', write }, { suiteName: 1 })

const fold = createVitestRunFold(['/r'], { logs: true })
expectTypeOf(fold).toEqualTypeOf<VitestRunFold>()
expectTypeOf(fold.reporter).toEqualTypeOf<Reporter>()
expectTypeOf(
  createVitestGitHubActions({
    roots: [],
    root: '/r',
    fold,
    log: () => {},
    warn: () => {},
    env: {},
  }),
).toEqualTypeOf<Reporter>()
// @ts-expect-error: `log` is required
createVitestGitHubActions({ roots: [], root: '/r', warn: () => {}, env: {} })
// @ts-expect-error: `root` is required
createVitestGitHubActions({ roots: [], log: () => {}, warn: () => {}, env: {} })

const report = vitestReportFile({
  root: '/r',
  name: 'junit',
  extension: 'xml',
  outputFile: undefined,
  log: () => {},
})
expectTypeOf(report.path).toEqualTypeOf<string | undefined>()
expectTypeOf(report.write).toEqualTypeOf<(text: string) => Promise<void>>()
// @ts-expect-error: `log` is required
vitestReportFile({ root: '/r', name: 'json', extension: 'json', outputFile: undefined })

expectTypeOf(loadVitestReporter('./r.ts', {}, '/r')).toEqualTypeOf<Promise<VitestReporter>>()
// @ts-expect-error: the root is required
loadVitestReporter('./r.ts', {})

const project = { name: 'web', root: '/r', config: { root: '/r' } }
expectTypeOf(
  createVitestReporterHost({
    reporters: [],
    projects: [project],
    config: {},
    log: () => {},
    error: () => {},
  }),
).toEqualTypeOf<Reporter>()
const hostOptions = { projects: [project], config: {}, log: () => {}, error: () => {} }
// @ts-expect-error: a reporter is an object, not a string
createVitestReporterHost({ ...hostOptions, reporters: ['x'] })
// @ts-expect-error: `projects` replaced `roots`
createVitestReporterHost({ reporters: [], roots: [], config: {}, log: () => {}, error: () => {} })

expectTypeOf<VitestReporterHostError['code']>().toEqualTypeOf<VitestReporterHostErrorCode>()
expectTypeOf<VitestReporterHostErrorCode>().toEqualTypeOf<
  'VITEST_DIALECT_NOT_BUILT' | 'VITEST_REPORTER_LOAD'
>()
expectTypeOf<VitestTestResult['state']>().toEqualTypeOf<
  'pending' | 'passed' | 'failed' | 'skipped'
>()
expectTypeOf<Extract<VitestTestResult, { state: 'passed' }>['errors']>().toEqualTypeOf<
  readonly SerializedError[] | undefined
>()
// @ts-expect-error: no such state
const bad: VitestTestResult['state'] = 'queued'
void bad
