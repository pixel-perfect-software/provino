// A host for Vitest 5.0.5 reporters (packages/vitest/src/node/types/reporter.ts, `Reporter`): the
// bus's events become Vitest's hooks, in Vitest's order (`cli/vitest-custom-reporter` records it),
// over the reported tasks of `reported-tasks.ts`. Each reporter's hook is awaited before the next
// is called, so a reporter sees one event at a time. Watch-only hooks (`onWatcherStart`,
// `onWatcherRerun`, `onTestRemoved`, `onServerRestart`), `onBrowserInit`, `onCoverage`,
// `onTestCaseArtifactRecord`, `onTestCaseBenchmark`, `onProcessTimeout` and the internal
// `onTaskUpdate` are never called.
import type { Reporter, RunEndReason, TaskId, TaskNode } from '@provino/types'
import {
  notHosted,
  ReportedEntities,
  type VitestTestCase,
  type VitestTestModule,
  type VitestTestProject,
  type VitestTestSuite,
} from './reported-tasks.ts'
import { createRunState } from './run-state.ts'

/**
 * A Vitest reporter: an object with any of the hooks (an instance of a reporter class, or a plain
 * object in the config).
 * @public
 */
export type VitestReporter = Readonly<Record<string, unknown>>

/**
 * `ReportedHookContext`.
 * @public
 */
export interface VitestReportedHook {
  readonly name: 'beforeAll' | 'afterAll' | 'beforeEach' | 'afterEach'
  readonly entity: VitestTestModule | VitestTestSuite | VitestTestCase
}

/**
 * What the host needs of the run.
 * @public
 */
export interface VitestReporterHostOptions {
  readonly reporters: readonly VitestReporter[]
  /** Each project's root, by the project's place among the run's projects. */
  readonly roots: readonly string[]
  /** The resolved root config a reporter reads as `vitest.config` (with `root`). */
  readonly config: Readonly<Record<string, unknown>>
  /** Vitest's `logger.log` (stdout) and `logger.error`/`warn` (stderr). */
  readonly log: (text: string) => void
  readonly error: (text: string) => void
}

/** The hook names Vitest calls that this host calls too, in no order. */
const HOSTED_HOOKS: ReadonlySet<string> = new Set([
  'onInit',
  'onTestRunStart',
  'onTestRunEnd',
  'onTestModuleQueued',
  'onTestModuleCollected',
  'onTestModuleStart',
  'onTestModuleEnd',
  'onTestSuiteReady',
  'onTestSuiteResult',
  'onTestCaseReady',
  'onTestCaseResult',
  'onTestCaseAnnotate',
  'onHookStart',
  'onHookEnd',
  'onUserConsoleLog',
])

/** `TestRunEndReason`: an interrupted, terminated or hung-up run is `interrupted`. */
function endReason(reason: RunEndReason): 'passed' | 'interrupted' | 'failed' {
  return reason === 'passed' || reason === 'failed' ? reason : 'interrupted'
}

const HOOK_NAMES: ReadonlySet<string> = new Set([
  'beforeAll',
  'afterAll',
  'beforeEach',
  'afterEach',
])

/**
 * The `vitest` object `onInit` is given, as a stand-in (compat): `config`, `logger` (`log`,
 * `error`, `warn`, `printError` as a plain write), `state.getReportedEntityById`,
 * `projects`, `getRootProject()` and `getProjectByName()`; any other member throws
 * `VITEST_DIALECT_NOT_BUILT` naming it.
 */
function vitestStandIn(
  options: VitestReporterHostOptions,
  entities: () => ReportedEntities,
): Readonly<Record<string, unknown>> {
  const config = options.config
  const rootName = typeof config.name === 'string' ? config.name : ''
  const base: Record<string, unknown> = {
    config,
    logger: {
      log: (...args: unknown[]) => options.log(`${args.map(String).join(' ')}\n`),
      error: (...args: unknown[]) => options.error(`${args.map(String).join(' ')}\n`),
      warn: (...args: unknown[]) => options.error(`${args.map(String).join(' ')}\n`),
      printError: (error: unknown) => {
        const shown = error instanceof Error ? (error.stack ?? String(error)) : String(error)
        options.error(`${shown}\n`)
      },
    },
    state: {
      getReportedEntityById: (id: string) => entities().byId(id as TaskId),
    },
    get projects(): readonly VitestTestProject[] {
      return [entities().project(rootName)]
    },
    getRootProject: () => entities().project(rootName),
    getProjectByName: (name: string) => entities().project(name),
  }
  return new Proxy(base, {
    get(target, key, receiver) {
      if (typeof key === 'symbol' || key === 'then' || key === 'toJSON' || key in target) {
        return Reflect.get(target, key, receiver)
      }
      return notHosted(`vitest.${key}`)
    },
  })
}

/**
 * The bus reporter that drives Vitest reporters. Register it after nothing that needs its state:
 * it folds the run itself.
 * @public
 */
export function createVitestReporterHost(options: VitestReporterHostOptions): Reporter {
  const { state, reporter: fold } = createRunState(options.roots)
  let entities = new ReportedEntities(state, options.config, () => vitest)
  const vitest = vitestStandIn(options, () => entities)
  const started = new Set<TaskId>()
  const call = async (hook: string, ...args: unknown[]): Promise<void> => {
    if (!HOSTED_HOOKS.has(hook)) return
    for (const reporter of options.reporters) {
      const fn = reporter[hook]
      if (typeof fn === 'function') await fn.apply(reporter, args)
    }
  }
  const entityOf = (fileId: TaskId, node: TaskNode) => {
    const file = state.files.get(fileId)
    return file === undefined ? undefined : entities.entity(file, node)
  }
  const moduleOf = (fileId: TaskId): VitestTestModule | undefined => {
    const file = state.files.get(fileId)
    return file === undefined ? undefined : entities.module(file)
  }
  const ready = async (task: TaskNode): Promise<void> => {
    if (started.has(task.id)) return
    started.add(task.id)
    const entity = entityOf(task.fileId, task)
    await call(task.type === 'suite' ? 'onTestSuiteReady' : 'onTestCaseReady', entity)
  }
  const hookContext = (
    owner: TaskNode,
    testId: TaskId | null,
    kind: string,
  ): VitestReportedHook | undefined => {
    if (!HOOK_NAMES.has(kind)) return undefined
    const file = state.files.get(owner.fileId)
    if (file === undefined) return undefined
    const node = testId === null ? owner : (file.nodes.get(testId) ?? owner)
    return { name: kind as VitestReportedHook['name'], entity: entities.entity(file, node) }
  }
  let initialized = false
  return {
    name: 'vitest-reporter-host',
    'run:start': async (info, files) => {
      fold['run:start']?.(info, files)
      started.clear()
      entities = new ReportedEntities(state, options.config, () => vitest)
      if (!initialized) {
        initialized = true
        await call('onInit', vitest)
      }
      const project = (name: string) => entities.project(name)
      await call(
        'onTestRunStart',
        files.map((file) => ({
          moduleId: moduleOf(file.fileId)?.moduleId ?? file.path,
          taskId: file.fileId,
          project: project(file.project),
          testLines: undefined,
          toJSON: () => ({ moduleId: moduleOf(file.fileId)?.moduleId ?? file.path }),
        })),
      )
    },
    'file:queued': async (info) => {
      fold['file:queued']?.(info)
      await call('onTestModuleQueued', moduleOf(info.fileId))
    },
    'file:start': (info, workerId) => {
      fold['file:start']?.(info, workerId)
    },
    'file:collected': async (info, event) => {
      fold['file:collected']?.(info, event)
      const module = moduleOf(info.fileId)
      await call('onTestModuleCollected', module)
      await call('onTestModuleStart', module)
    },
    'task:start': async (task) => {
      await ready(task)
    },
    'test:attempt-end': (task, event) => {
      fold['test:attempt-end']?.(task, event)
    },
    'hook:start': async (owner, event) => {
      const hook = hookContext(owner, event.testId, event.kind)
      if (hook !== undefined) await call('onHookStart', hook)
    },
    'hook:end': async (owner, event) => {
      const hook = hookContext(owner, event.testId, event.kind)
      if (hook !== undefined) await call('onHookEnd', hook)
    },
    annotation: async (test, event) => {
      const annotation = {
        message: event.message,
        type: event.kind,
        ...(event.location === null ? {} : { location: event.location }),
      }
      entities.annotate(test.id, annotation)
      await call('onTestCaseAnnotate', entityOf(test.fileId, test), annotation)
    },
    'task:end': async (task, event) => {
      // A skipped or todo test is ready and has its result at once (`cli/vitest-custom-reporter`).
      await ready(task)
      fold['task:end']?.(task, event)
      await call(
        task.type === 'suite' ? 'onTestSuiteResult' : 'onTestCaseResult',
        entityOf(task.fileId, task),
      )
    },
    console: async (info, event) => {
      fold.console?.(info, event)
      await call('onUserConsoleLog', {
        content: event.text,
        type: event.stream,
        taskId: event.taskId ?? undefined,
        time: Date.now(),
        size: event.text.length,
        browser: false,
      })
    },
    unhandled: (file, event) => {
      fold.unhandled?.(file, event)
    },
    'file:end': async (result) => {
      fold['file:end']?.(result)
      await call('onTestModuleEnd', moduleOf(result.file.fileId))
    },
    'run:end': async (summary) => {
      fold['run:end']?.(summary)
      const modules = [...state.files.values()]
        .filter((file) => file.result !== undefined)
        .map((file) => entities.module(file))
      await call('onTestRunEnd', modules, [...state.unhandled], endReason(summary.reason))
    },
  }
}
