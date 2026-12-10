// Track 8 §Types → "Type tests that gate CI" (T8.1): environments and coverage.
import type {
  ContextEnvironmentInstance,
  ContributionContracts,
  CoverageOptions,
  Environment,
  EnvironmentHelper,
  EnvironmentInstance,
  EnvironmentPrepareContext,
  EnvironmentTeardownReport,
  LifecycleEvent,
  LifecycleHookKind,
  LifecycleHookRef,
  LifecycleListener,
  LifecycleMode,
  LifecycleRef,
  RawCoverage,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

declare const environment: EnvironmentHelper

const custom: Environment<'my-env', { port: number }> = {
  name: 'my-env',
  realms: ['context'],
  setup(ctx) {
    expectTypeOf(ctx.options.port).toEqualTypeOf<number>()
    return { global: globalThis, teardown() {} }
  },
}
expectTypeOf(custom.name).toEqualTypeOf<'my-env'>()
// Any environment, whatever its options, is a valid `environment` contribution.
const contributed: ContributionContracts['environment'] = custom

// Built-in names get checked options; custom ones take anything.
environment({ name: 'jsdom', options: { url: 'http://x/' } })
environment({ name: './my-env.ts', options: { anything: 1 } })
// @ts-expect-error jsdom has no `width`
environment({ name: 'jsdom', options: { width: 3 } })
// @ts-expect-error happy-dom has no `html`
environment({ name: 'happy-dom', options: { html: '<p>' } })
// @ts-expect-error exactOptionalPropertyTypes: context cannot be explicitly undefined
const inst: EnvironmentInstance = { global: globalThis, context: undefined, teardown() {} }

// A context-realm instance must carry its context; a worker-realm one may not.
const worker: EnvironmentInstance = { global: globalThis, teardown() {} }
void worker
// @ts-expect-error a context-realm instance needs `context`
const noContext: ContextEnvironmentInstance = { global: globalThis, teardown() {} }
void noContext
expectTypeOf<ContextEnvironmentInstance>().toExtend<EnvironmentInstance>()
expectTypeOf<ContextEnvironmentInstance['context']>().toEqualTypeOf<import('node:vm').Context>()

// A teardown returns nothing for a clean teardown, or a report of the globals it could not restore
// (decision D22), synchronously or not.
expectTypeOf<EnvironmentTeardownReport['leakedGlobals']>().toEqualTypeOf<readonly string[]>()
type Teardown = EnvironmentInstance['teardown']
expectTypeOf<() => void>().toExtend<Teardown>()
expectTypeOf<() => Promise<void>>().toExtend<Teardown>()
expectTypeOf<() => EnvironmentTeardownReport>().toExtend<Teardown>()
expectTypeOf<() => EnvironmentTeardownReport | undefined>().toExtend<Teardown>()
expectTypeOf<() => Promise<EnvironmentTeardownReport>>().toExtend<Teardown>()
expectTypeOf<() => Promise<EnvironmentTeardownReport | undefined>>().toExtend<Teardown>()
expectTypeOf<() => string>().not.toExtend<Teardown>()
expectTypeOf<() => Promise<string>>().not.toExtend<Teardown>()
expectTypeOf<() => { readonly leakedGlobals: readonly symbol[] }>().not.toExtend<Teardown>()
// The shared modules the file left holding its own work, evaluated per file from then on (D127).
expectTypeOf<EnvironmentTeardownReport['perFileModules']>().toEqualTypeOf<
  readonly string[] | undefined
>()
const perFileReport: EnvironmentTeardownReport = {
  leakedGlobals: [],
  perFileModules: ['/p/node_modules/a/index.js'],
}
void perFileReport
// @ts-expect-error a module is named by its path, not by its exports
const perFileWrong: EnvironmentTeardownReport = { leakedGlobals: [], perFileModules: [{}] }
void perFileWrong
// @ts-expect-error exactOptionalPropertyTypes: leave the key out rather than set it to undefined
const perFileUndefined: EnvironmentTeardownReport = { leakedGlobals: [], perFileModules: undefined }
void perFileUndefined
const reporting: EnvironmentInstance = {
  global: globalThis,
  teardown: () => ({ leakedGlobals: ['__stuck', 'Symbol(stuck)'] }),
}
const reportingLater: EnvironmentInstance = {
  global: globalThis,
  async teardown() {
    return { leakedGlobals: [] }
  },
}
const maybeReporting: EnvironmentInstance = {
  global: globalThis,
  teardown: () => (Math.random() > 0.5 ? { leakedGlobals: ['__stuck'] } : undefined),
}
// @ts-expect-error a teardown returns a report or nothing, not another shape
const wrongShape: EnvironmentInstance = { global: globalThis, teardown: () => ({ leaked: ['x'] }) }
const symbolKeys: EnvironmentInstance = {
  global: globalThis,
  // @ts-expect-error the keys are strings: a symbol key is reported as String(symbol)
  teardown: () => ({ leakedGlobals: [Symbol('stuck')] }),
}
const wrongShapeLater: EnvironmentInstance = {
  global: globalThis,
  // @ts-expect-error the same rule when the teardown is async
  async teardown() {
    return { leakedGlobals: 'stuck' }
  },
}
const report: EnvironmentTeardownReport = { leakedGlobals: ['x'] }
// @ts-expect-error the report's list is read-only
report.leakedGlobals.push('y')

// Jest's handleTestEvent sees the lifecycle events.
expectTypeOf<
  Parameters<NonNullable<EnvironmentInstance['onTestEvent']>>[0]
>().toEqualTypeOf<LifecycleEvent>()
// An environment may name where a registration made while the file runs goes: a suite as the
// lifecycle events named it, or nothing.
expectTypeOf<ReturnType<NonNullable<EnvironmentInstance['registrationTarget']>>>().toEqualTypeOf<
  LifecycleRef | undefined
>()
const naming: EnvironmentInstance = {
  global: globalThis,
  teardown() {},
  // @ts-expect-error it names a suite by its ref, not by its name
  registrationTarget: () => 'later',
}

const cov: CoverageOptions = {
  thresholds: {
    branches: 80,
    statements: -10,
    autoUpdate: (n) => Math.floor(n),
    groups: { 'src/api/**': { lines: 100, perFile: true } },
  },
}
declare const raw: RawCoverage
if (raw.kind === 'v8') expectTypeOf(raw.scripts).items.toHaveProperty('url')
// @ts-expect-error not a coverage metric
const badThresholds: CoverageOptions = { thresholds: { lines: 90, paths: 80 } }

export {
  badThresholds,
  contributed,
  cov,
  inst,
  maybeReporting,
  report,
  reporting,
  reportingLater,
  symbolKeys,
  wrongShape,
  wrongShapeLater,
}

// The lifecycle events are a closed union over `type`, with nodes by identity (`LifecycleRef`).
declare const ref: LifecycleRef
const listener: LifecycleListener = (event) => {
  if (event.type === 'fn-end') {
    expectTypeOf(event.failed).toEqualTypeOf<boolean>()
    expectTypeOf(event.error).toEqualTypeOf<unknown>()
  }
  if (event.type === 'define-test') {
    expectTypeOf(event.mode).toEqualTypeOf<LifecycleMode>()
    expectTypeOf(event.concurrent).toEqualTypeOf<boolean>()
  }
  if (event.type === 'test-done') expectTypeOf(event.errors).toEqualTypeOf<readonly unknown[]>()
  // A hook's events name it by identity, the same object `define-hook` carried; no ordinal.
  if (event.type === 'define-hook' || event.type === 'hook-start' || event.type === 'hook-end') {
    expectTypeOf(event.hook).toEqualTypeOf<LifecycleHookRef>()
    expectTypeOf(event.kind).toEqualTypeOf<LifecycleHookKind>()
  }
  // @ts-expect-error the hook events carry the hook, not an ordinal
  if (event.type === 'hook-start') void event.ordinal
  // @ts-expect-error no such event
  if (event.type === 'test-exploded') return
}
const retryEvent: LifecycleEvent = { type: 'test-retry', ref, keepEarlierErrors: true }
// @ts-expect-error a retry says whether it keeps the errors
const badRetry: LifecycleEvent = { type: 'test-retry', ref }
// @ts-expect-error a node is `file`, `suite` or `test`
const badRef: LifecycleRef = { type: 'hook', name: 'x' }
declare const hook: LifecycleHookRef
// @ts-expect-error a teardown or a callback is not a lifecycle hook
const badHook: LifecycleHookRef = { kind: 'teardown' }
// @ts-expect-error `hook-start` names its hook
const unnamedHook: LifecycleEvent = {
  type: 'hook-start',
  owner: ref,
  kind: 'beforeEach',
  test: undefined,
}
const namedHook: LifecycleEvent = {
  type: 'hook-start',
  hook,
  owner: ref,
  kind: 'beforeEach',
  test: undefined,
}
void [listener, retryEvent, badRetry, badRef, badHook, unnamedHook, namedHook]

// A prepare context: an environment may load a project module through the project's transform.
expectTypeOf<EnvironmentPrepareContext['importProjectModule']>().toEqualTypeOf<
  (path: string) => Promise<unknown>
>()
type Prepare = NonNullable<Environment['prepare']>
// One that ignores the context, or has no options at all, still fits.
expectTypeOf<(options: Record<string, never>) => unknown>().toExtend<Prepare>()
expectTypeOf<() => void>().toExtend<Prepare>()
const loadsAModule: Environment<'loads', { module: string }> = {
  name: 'loads',
  realms: ['worker'],
  prepare: async (options, context) => context?.importProjectModule(options.module),
  setup: () => ({ global: globalThis, teardown() {} }),
}
void loadsAModule
declare const prepareContext: EnvironmentPrepareContext
// @ts-expect-error a module is named by its path, a string
void prepareContext.importProjectModule(42)
const wrongContext: Environment<'wrong', { module: string }> = {
  name: 'wrong',
  realms: ['worker'],
  // @ts-expect-error the context's loader takes a path, not the options object
  prepare: async (options, context) => context?.importProjectModule(options),
  setup: () => ({ global: globalThis, teardown() {} }),
}
void wrongContext
