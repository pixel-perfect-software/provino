// The run as Vitest's node-side reporters see it, folded from the bus's events: each file's task
// tree, every task's result, the console output each task wrote, the annotations, the attempts a
// test took, and the errors no task owns. The junit and github-actions reporters and the
// custom-reporter host read it.
import { join } from 'node:path'
import type {
  FileInfo,
  FileResult,
  Reporter,
  ReporterHandlers,
  RunSummary,
  SerializedError,
  TaskId,
  TaskNode,
  TaskResult,
  UnhandledErrorOrigin,
} from '@provino/types'
import { treeOrder } from './tree-order.ts'

/** One console write, as Vitest keeps it on a task (`task.logs`). */
export interface VitestLog {
  readonly content: string
  readonly type: 'stdout' | 'stderr'
  readonly taskId: TaskId | null
}

/**
 * `TestAnnotation`: one `annotate()` of a test.
 * @public
 */
export interface VitestAnnotation {
  readonly message: string
  readonly type: string
  readonly location?: { readonly file: string; readonly line: number; readonly column: number }
}

/** One file of the run. */
export interface FileState {
  readonly info: FileInfo
  nodes: Map<TaskId, TaskNode>
  /** Every node of the file's tree, parents before children (the file node first). */
  order: TaskId[]
  /** Tests were added while the file ran: `order` is read again from `nodes` when it ends. */
  grown: boolean
  readonly results: Map<TaskId, TaskResult>
  /** Attempts that ended and were retried, by test (Vitest's `retryCount`). */
  readonly retries: Map<TaskId, number>
  /** Kept only when a reader prints them (junit's `includeConsoleOutput`). */
  readonly logs: Map<TaskId | null, VitestLog[]>
  readonly annotations: Map<TaskId, VitestAnnotation[]>
  /** The collection's own errors (a file that failed to load). */
  collectErrors: readonly SerializedError[]
  loadFailed: boolean
  /** A worker took it (`file:start`): Vitest's module leaves `queued`. */
  started: boolean
  result: FileResult | undefined
}

/** An error no task owns, with where Vitest's runtime would say it came from. */
export interface UnhandledState {
  readonly error: SerializedError
  readonly origin: UnhandledErrorOrigin
  readonly file: FileInfo | null
  readonly lastTestId: TaskId | null
}

/** The folded run. */
export interface RunState {
  readonly files: Map<TaskId, FileState>
  /** The files in the order they were queued (Vitest's specifications). */
  readonly queue: TaskId[]
  readonly unhandled: UnhandledState[]
  summary: RunSummary | undefined
  /** Each project's root by the project's place among the run's projects. */
  readonly roots: readonly string[]
}

/** The handlers that fold the run: each a plain update, none awaits anything. */
export type RunStateFold = Required<
  Pick<
    ReporterHandlers,
    | 'run:start'
    | 'file:queued'
    | 'file:start'
    | 'file:collected'
    | 'tasks:added'
    | 'test:attempt-end'
    | 'task:end'
    | 'annotation'
    | 'console'
    | 'unhandled'
    | 'file:end'
    | 'run:end'
  >
>

/**
 * A fresh state and the handlers that fold the run into it. `logs` keeps each task's console
 * output (only junit's `includeConsoleOutput` reads it).
 */
export function createRunState(
  roots: readonly string[],
  options: { readonly logs?: boolean } = {},
): { readonly state: RunState; readonly fold: RunStateFold } {
  const state: RunState = { files: new Map(), queue: [], unhandled: [], summary: undefined, roots }
  const stateOf = (info: FileInfo): FileState => {
    let file = state.files.get(info.fileId)
    if (file === undefined) {
      file = {
        info,
        nodes: new Map(),
        order: [],
        grown: false,
        results: new Map(),
        retries: new Map(),
        logs: new Map(),
        annotations: new Map(),
        collectErrors: [],
        loadFailed: false,
        started: false,
        result: undefined,
      }
      state.files.set(info.fileId, file)
    }
    return file
  }
  const fold: RunStateFold = {
    'run:start': (_info, files) => {
      state.files.clear()
      state.queue.length = 0
      state.unhandled.length = 0
      state.summary = undefined
      for (const info of files) stateOf(info)
    },
    'file:queued': (info) => {
      stateOf(info)
      if (!state.queue.includes(info.fileId)) state.queue.push(info.fileId)
    },
    'file:start': (info) => {
      stateOf(info).started = true
    },
    'file:collected': (info, event) => {
      const file = stateOf(info)
      file.started = true
      file.nodes = new Map(event.tasks.map((task) => [task.id, task]))
      file.order = event.tasks.map((task) => task.id)
      file.grown = false
      file.collectErrors = event.errors
      file.loadFailed = event.loadFailed === true
    },
    // The added tests and their parents' new copies; `order` waits for the file's end.
    'tasks:added': (info, event, parents) => {
      const file = stateOf(info)
      for (const task of event.tasks) file.nodes.set(task.id, task)
      for (const parent of parents) file.nodes.set(parent.id, parent)
      file.grown = true
    },
    'test:attempt-end': (task, event) => {
      if (!event.willRetry) return
      const file = state.files.get(task.fileId)
      file?.retries.set(task.id, (file.retries.get(task.id) ?? 0) + 1)
    },
    'task:end': (task, event) => {
      state.files.get(task.fileId)?.results.set(task.id, event.result)
    },
    annotation: (test, event) => {
      const file = state.files.get(test.fileId)
      if (file === undefined) return
      const list = file.annotations.get(test.id) ?? []
      list.push({
        message: event.message,
        type: event.kind,
        ...(event.location === null ? {} : { location: event.location }),
      })
      file.annotations.set(test.id, list)
    },
    console: (info, event) => {
      if (options.logs !== true) return
      const file = stateOf(info)
      const list = file.logs.get(event.taskId) ?? []
      list.push({ content: event.text, type: event.stream, taskId: event.taskId })
      file.logs.set(event.taskId, list)
    },
    unhandled: (file, event) => {
      state.unhandled.push({
        error: event.error,
        origin: event.origin,
        file,
        lastTestId: event.lastTestId,
      })
    },
    'file:end': (result) => {
      const file = stateOf(result.file)
      file.result = result
      if (file.grown) {
        file.order = treeOrder(file.nodes, result.file.fileId).map((task) => task.id)
        file.grown = false
      }
    },
    'run:end': (summary) => {
      state.summary = summary
    },
  }
  return { state, fold }
}

/**
 * A run state another reporter folds: `reporter` goes on the bus before every reporter that reads
 * it, so junit and github-actions share one fold of the run.
 * @public
 */
export interface VitestRunFold {
  readonly reporter: Reporter
}

const SHARED = new WeakMap<VitestRunFold, RunState>()

/**
 * One fold of the run for several of Vitest's reporters (`createVitestJUnit`,
 * `createVitestGitHubActions`): register `reporter` first. `logs` keeps console output.
 * @public
 */
export function createVitestRunFold(
  roots: readonly string[],
  options: { readonly logs?: boolean } = {},
): VitestRunFold {
  const { state, fold } = createRunState(roots, options)
  const shared: VitestRunFold = { reporter: { name: 'vitest-run-state', ...fold } }
  SHARED.set(shared, state)
  return shared
}

/**
 * The state a reporter reads, and the handlers it must spread: none when the run is folded by a
 * shared `VitestRunFold` registered before it.
 */
export function runStateFor(
  shared: VitestRunFold | undefined,
  roots: readonly string[],
  options: { readonly logs?: boolean } = {},
): { readonly state: RunState; readonly fold: Partial<RunStateFold> } {
  const known = shared === undefined ? undefined : SHARED.get(shared)
  return known === undefined ? createRunState(roots, options) : { state: known, fold: {} }
}

/** The project root a file's paths are under. */
export function rootOf(state: RunState, info: FileInfo): string {
  return state.roots[info.projectIndex ?? 0] ?? state.roots[0] ?? ''
}

/** The children of a file or suite node, in the order they ran. */
export function childrenOf(file: FileState, id: TaskId): TaskNode[] {
  const node = file.nodes.get(id)
  if (node === undefined || node.type === 'test') return []
  const order = id === file.info.fileId ? file.result?.childOrder : file.results.get(id)?.childOrder
  return (order ?? node.children).flatMap((child) => {
    const found = file.nodes.get(child)
    return found === undefined ? [] : [found]
  })
}

/** The names of a task from the file down (the file's own not among them). */
export function namesOf(file: FileState, id: TaskId): string[] {
  const names: string[] = []
  let node = file.nodes.get(id)
  while (node !== undefined && node.type !== 'file') {
    names.unshift(node.name)
    node = node.parentId === null ? undefined : file.nodes.get(node.parentId)
  }
  return names
}

/**
 * Whether Vitest counts the test as skipped (`task.mode` `skip` or `todo`): declared so, or
 * skipped at run time (a failed `beforeAll` skips the suite's tests; `ctx.skip()` sets
 * `test.mode = 'skip'`, runtime/runner/run.ts L715-L717).
 */
export function isSkipped(node: TaskNode, result: TaskResult | undefined): boolean {
  return (
    node.mode === 'skip' ||
    node.mode === 'todo' ||
    result?.state === 'skip' ||
    result?.state === 'todo'
  )
}

/**
 * The `type` Vitest gives an unhandled error (`state.catchError`, from the runtime's
 * `errorCatcher.ts` L36-L38): an uncaught exception or a rejection; anything else the worker
 * reports is Vitest's `Unhandled Error`.
 */
export function unhandledType(origin: UnhandledErrorOrigin): string {
  if (origin === 'uncaughtException') return 'Uncaught Exception'
  if (origin === 'unhandledRejection') return 'Unhandled Rejection'
  return 'Unhandled Error'
}

/**
 * What Vitest's runtime tags an unhandled error with (`VITEST_TEST_PATH`, the file that ran;
 * `VITEST_TEST_NAME`, the test that ran last), for `printVitestError`.
 */
export function unhandledOrigin(
  state: RunState,
  entry: UnhandledState,
): { readonly testPath?: string; readonly testName?: string } {
  if (entry.file === null) return {}
  const testPath = join(rootOf(state, entry.file), entry.file.path)
  const last =
    entry.lastTestId === null
      ? undefined
      : state.files.get(entry.file.fileId)?.nodes.get(entry.lastTestId)
  return last?.type === 'test' ? { testPath, testName: last.name } : { testPath }
}
