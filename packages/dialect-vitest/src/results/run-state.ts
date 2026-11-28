// The run as Vitest's node-side reporters see it, folded from the bus's events: each file's task
// tree, every task's result, the console output each task wrote, the attempts a test took, and the
// errors no task owns. The junit and github-actions reporters and the custom-reporter host read it.
import type {
  FileInfo,
  FileResult,
  Reporter,
  RunSummary,
  SerializedError,
  TaskId,
  TaskNode,
  TaskResult,
} from '@provino/types'

/** One console write, as Vitest keeps it on a task (`task.logs`). */
export interface VitestLog {
  readonly content: string
  readonly type: 'stdout' | 'stderr'
  readonly taskId: TaskId | null
}

/** One file of the run. */
export interface FileState {
  readonly info: FileInfo
  nodes: Map<TaskId, TaskNode>
  /** Every node of the file's tree, parents before children (the file node first). */
  order: TaskId[]
  readonly results: Map<TaskId, TaskResult>
  /** Attempts that ended and were retried, by test (Vitest's `retryCount`). */
  readonly retries: Map<TaskId, number>
  readonly logs: Map<TaskId | null, VitestLog[]>
  /** The collection's own errors (a file that failed to load). */
  collectErrors: readonly SerializedError[]
  loadFailed: boolean
  result: FileResult | undefined
}

/** The folded run. */
export interface RunState {
  readonly files: Map<TaskId, FileState>
  readonly unhandled: SerializedError[]
  summary: RunSummary | undefined
  /** Each project's root by the project's place among the run's projects. */
  readonly roots: readonly string[]
}

/** A fresh state, and the reporter that folds the run into it (register it first). */
export function createRunState(roots: readonly string[]): {
  readonly state: RunState
  readonly reporter: Reporter
} {
  const state: RunState = { files: new Map(), unhandled: [], summary: undefined, roots }
  const stateOf = (info: FileInfo): FileState => {
    let file = state.files.get(info.fileId)
    if (file === undefined) {
      file = {
        info,
        nodes: new Map(),
        order: [],
        results: new Map(),
        retries: new Map(),
        logs: new Map(),
        collectErrors: [],
        loadFailed: false,
        result: undefined,
      }
      state.files.set(info.fileId, file)
    }
    return file
  }
  const reporter: Reporter = {
    name: 'vitest-run-state',
    'run:start': (_info, files) => {
      state.files.clear()
      state.unhandled.length = 0
      state.summary = undefined
      for (const info of files) stateOf(info)
    },
    'file:queued': (info) => {
      stateOf(info)
    },
    'file:start': (info) => {
      stateOf(info)
    },
    'file:collected': (info, event) => {
      const file = stateOf(info)
      file.nodes = new Map(event.tasks.map((task) => [task.id, task]))
      file.order = event.tasks.map((task) => task.id)
      file.collectErrors = event.errors
      file.loadFailed = event.loadFailed === true
    },
    'test:attempt-end': (task, event) => {
      if (!event.willRetry) return
      const file = state.files.get(task.fileId)
      file?.retries.set(task.id, (file.retries.get(task.id) ?? 0) + 1)
    },
    'task:end': (task, event) => {
      state.files.get(task.fileId)?.results.set(task.id, event.result)
    },
    console: (info, event) => {
      const file = stateOf(info)
      const list = file.logs.get(event.taskId) ?? []
      list.push({ content: event.text, type: event.stream, taskId: event.taskId })
      file.logs.set(event.taskId, list)
    },
    unhandled: (_file, event) => {
      state.unhandled.push(event.error)
    },
    'file:end': (result) => {
      stateOf(result.file).result = result
    },
    'run:end': (summary) => {
      state.summary = summary
    },
  }
  return { state, reporter }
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

/**
 * Whether Vitest counts the test as skipped (`task.mode` `skip` or `todo`): declared so, or
 * skipped at run time (a failed `beforeAll` skips the suite's tests, `ctx.skip()`).
 */
export function isSkipped(node: TaskNode, result: TaskResult | undefined): boolean {
  return (
    node.mode === 'skip' ||
    node.mode === 'todo' ||
    result?.state === 'skip' ||
    result?.state === 'todo'
  )
}
