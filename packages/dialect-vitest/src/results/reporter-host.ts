// A host for Vitest 5.0.5 reporters (packages/vitest/src/node/types/reporter.ts, `Reporter`): the
// bus's events become Vitest's hooks, in Vitest's order (`cli/vitest-custom-reporter` records it),
// over the reported tasks of `reported-tasks.ts`. Every reporter is called for every hook at once
// and the hook awaits them all, as `Vitest.report` does (core.ts L1772-L1781); the first that
// threw then fails the event, which the bus records and the run fails on. Watch-only hooks
// (`onWatcherStart`, `onWatcherRerun`, `onTestRemoved`, `onServerRestart`), `onBrowserInit`,
// `onCoverage`, `onTestCaseArtifactRecord`, `onTestCaseBenchmark`, `onProcessTimeout` and the
// internal `onTaskUpdate` are never called.
import type { Reporter, RunEndReason, RuntimeHookKind, TaskId, TaskNode } from '@provino/types'
import {
  notHosted,
  ReportedEntities,
  type VitestHostedProject,
  type VitestTestCase,
  type VitestTestModule,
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
  /** The run's projects, in the order of a file's `projectIndex`. */
  readonly projects: readonly VitestHostedProject[]
  /** The resolved root config a reporter reads as `vitest.config` (with `root`). */
  readonly config: Readonly<Record<string, unknown>>
  /** Vitest's `logger.log` (stdout) and `logger.error`/`warn` (stderr). */
  readonly log: (text: string) => void
  readonly error: (text: string) => void
}

/** The hooks Vitest calls that this host calls too. */
type HostedHook =
  | 'onInit'
  | 'onTestRunStart'
  | 'onTestRunEnd'
  | 'onTestModuleQueued'
  | 'onTestModuleCollected'
  | 'onTestModuleStart'
  | 'onTestModuleEnd'
  | 'onTestSuiteReady'
  | 'onTestSuiteResult'
  | 'onTestCaseReady'
  | 'onTestCaseResult'
  | 'onTestCaseAnnotate'
  | 'onHookStart'
  | 'onHookEnd'
  | 'onUserConsoleLog'

/** The hooks a task, hook or annotation event reaches: none of them implemented, those events cost nothing. */
const TASK_HOOKS: readonly HostedHook[] = [
  'onTestSuiteReady',
  'onTestSuiteResult',
  'onTestCaseReady',
  'onTestCaseResult',
  'onTestCaseAnnotate',
  'onHookStart',
  'onHookEnd',
]

/** `TestRunEndReason`: an interrupted, terminated or hung-up run is `interrupted`. */
function endReason(reason: RunEndReason): 'passed' | 'interrupted' | 'failed' {
  return reason === 'passed' || reason === 'failed' ? reason : 'interrupted'
}

function isReportedHook(kind: RuntimeHookKind): kind is VitestReportedHook['name'] {
  return (
    kind === 'beforeAll' || kind === 'afterAll' || kind === 'beforeEach' || kind === 'afterEach'
  )
}

/** A member the stand-in has, else `VITEST_DIALECT_NOT_BUILT` naming it. */
function hosting<T extends object>(target: T, path: string): T {
  return new Proxy(target, {
    get(object, key, receiver) {
      if (typeof key === 'symbol' || key === 'then' || key === 'toJSON' || key in object) {
        return Reflect.get(object, key, receiver)
      }
      return notHosted(`${path}.${key}`)
    },
  })
}

/**
 * The `vitest` object `onInit` is given, as a stand-in (compat): `config`, `logger` (`log`,
 * `error`, `warn`, `printError` as a plain write), `state.getReportedEntityById`,
 * `projects`, `getRootProject()` and `getProjectByName()`; any other member, of it, its
 * `state` or its `logger`, throws `VITEST_DIALECT_NOT_BUILT` naming it.
 */
function vitestStandIn(
  options: VitestReporterHostOptions,
  entities: () => ReportedEntities,
): Readonly<Record<string, unknown>> {
  const line = (args: readonly unknown[]): string => `${args.map(String).join(' ')}\n`
  return hosting(
    {
      config: options.config,
      logger: hosting(
        {
          log: (...args: unknown[]) => options.log(line(args)),
          error: (...args: unknown[]) => options.error(line(args)),
          warn: (...args: unknown[]) => options.error(line(args)),
          printError: (error: unknown) => {
            const shown = error instanceof Error ? (error.stack ?? String(error)) : String(error)
            options.error(`${shown}\n`)
          },
        },
        'vitest.logger',
      ),
      state: hosting(
        { getReportedEntityById: (id: string) => entities().byId(id as TaskId) },
        'vitest.state',
      ),
      get projects() {
        return entities().projects
      },
      getRootProject: () => entities().rootProject,
      getProjectByName: (name: string) => entities().projectByName(name),
    },
    'vitest',
  )
}

/**
 * The bus reporter that drives Vitest reporters. It folds the run itself.
 * @public
 */
export function createVitestReporterHost(options: VitestReporterHostOptions): Reporter {
  const { state, fold } = createRunState(options.projects.map((project) => project.root))
  const vitest = vitestStandIn(options, () => entities)
  const entities = new ReportedEntities(state, options.projects, options.config, () => vitest)
  const started = new Set<TaskId>()
  /** Every reporter's hook at once; the first that threw or rejected is thrown once all settled. */
  const call = async (hook: HostedHook, ...args: readonly unknown[]): Promise<void> => {
    const settled = await Promise.allSettled(
      options.reporters.map(async (reporter) => {
        const fn = reporter[hook]
        if (typeof fn === 'function') await fn.apply(reporter, args)
      }),
    )
    for (const each of settled) if (each.status === 'rejected') throw each.reason
  }
  // Known once `onInit` ran: whether a task, hook or annotation event has anything to call.
  const implemented = (hook: HostedHook): boolean =>
    options.reporters.some((reporter) => typeof reporter[hook] === 'function')
  let taskHooks = false
  let initialized = false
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
    await call(
      task.type === 'suite' ? 'onTestSuiteReady' : 'onTestCaseReady',
      entityOf(task.fileId, task),
    )
  }
  const hookContext = (
    owner: TaskNode,
    testId: TaskId | null,
    kind: RuntimeHookKind,
  ): VitestReportedHook | undefined => {
    if (!isReportedHook(kind)) return undefined
    const file = state.files.get(owner.fileId)
    if (file === undefined) return undefined
    const node = testId === null ? owner : (file.nodes.get(testId) ?? owner)
    return { name: kind, entity: entities.entity(file, node) }
  }
  return {
    ...fold,
    name: 'vitest-reporter-host',
    'run:start': async (info, files) => {
      fold['run:start'](info, files)
      started.clear()
      entities.reset()
      if (!initialized) {
        initialized = true
        taskHooks = TASK_HOOKS.some(implemented)
        await call('onInit', vitest)
      }
      await call(
        'onTestRunStart',
        files.map((file) => {
          const moduleId = moduleOf(file.fileId)?.moduleId ?? file.path
          const project = state.files.get(file.fileId)
          return {
            moduleId,
            taskId: file.fileId,
            project: project === undefined ? entities.rootProject : entities.projectOf(project),
            testLines: undefined,
            toJSON: () => ({ moduleId }),
          }
        }),
      )
    },
    'file:queued': async (info) => {
      fold['file:queued'](info)
      await call('onTestModuleQueued', moduleOf(info.fileId))
    },
    'file:collected': async (info, event) => {
      fold['file:collected'](info, event)
      const module = moduleOf(info.fileId)
      // Both hooks run whichever threw; the first failure is the event's.
      const settled = await Promise.allSettled([
        call('onTestModuleCollected', module),
        call('onTestModuleStart', module),
      ])
      for (const each of settled) if (each.status === 'rejected') throw each.reason
    },
    // Tests added while the file ran: no Vitest hook announces them, but the fold keeps them.
    'tasks:added': (info, event, parents) => {
      fold['tasks:added'](info, event, parents)
    },
    'task:start': (task) => (taskHooks ? ready(task) : undefined),
    'hook:start': (owner, event) => {
      if (!taskHooks) return undefined
      const hook = hookContext(owner, event.testId, event.kind)
      return hook === undefined ? undefined : call('onHookStart', hook)
    },
    'hook:end': (owner, event) => {
      if (!taskHooks) return undefined
      const hook = hookContext(owner, event.testId, event.kind)
      return hook === undefined ? undefined : call('onHookEnd', hook)
    },
    annotation: (test, event) => {
      fold.annotation(test, event)
      if (!taskHooks) return undefined
      const annotation = state.files.get(test.fileId)?.annotations.get(test.id)?.at(-1)
      return call('onTestCaseAnnotate', entityOf(test.fileId, test), annotation)
    },
    'task:end': async (task, event) => {
      // A skipped or todo test is ready and has its result at once (`cli/vitest-custom-reporter`).
      if (taskHooks) await ready(task)
      fold['task:end'](task, event)
      if (!taskHooks) return
      await call(
        task.type === 'suite' ? 'onTestSuiteResult' : 'onTestCaseResult',
        entityOf(task.fileId, task),
      )
    },
    console: (info, event) => {
      fold.console(info, event)
      return call('onUserConsoleLog', {
        content: event.text,
        type: event.stream,
        taskId: event.taskId ?? undefined,
        time: Date.now(),
        size: event.text.length,
        browser: false,
      })
    },
    'file:end': async (result) => {
      fold['file:end'](result)
      await call('onTestModuleEnd', moduleOf(result.file.fileId))
    },
    'run:end': async (summary) => {
      fold['run:end'](summary)
      // Every queued module, in the queue's order (test-run.ts L143), whether it ran or not.
      const modules = state.queue.flatMap((fileId) => {
        const file = state.files.get(fileId)
        return file === undefined ? [] : [entities.module(file)]
      })
      await call(
        'onTestRunEnd',
        modules,
        state.unhandled.map((entry) => entry.error),
        endReason(summary.reason),
      )
    },
  }
}
