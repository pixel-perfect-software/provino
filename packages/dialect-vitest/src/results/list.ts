// T11.16: what `vitest list` prints (`node/cli/cli-api.ts` L252-L330: `processCollected`,
// `formatCollectedAsString`, `formatCollectedAsJSON`, `outputFileList`, `formatFilesAsString`,
// `formatFilesAsJSON`), built from a collect-only run's events as a neutral reporter.
import { join, relative } from 'node:path'
import type { FileInfo, Reporter, SerializedError, TaskId, TaskNode } from '@provino/types'
import { treeOrder } from './tree-order.ts'

/**
 * One collected test, as `vitest list --json` has it (`TestCollectJSONResult`, L350-L356).
 * @public
 */
export interface VitestListedTest {
  readonly name: string
  readonly file: string
  readonly projectName?: string
  readonly location?: { readonly line: number; readonly column: number }
}

/**
 * What the collector needs of the run.
 * @public
 */
export interface VitestListOptions {
  /** Each project's root, by the project's place among the run's projects. */
  readonly roots: readonly string[]
  /** Each project's name as Vitest shows it (`project.name`: empty for an unnamed root). */
  readonly projectNames: readonly string[]
  /** `includeTaskLocation`: each test's `location`. */
  readonly includeTaskLocation: boolean
}

/**
 * The collector: `reporter` goes on the bus, the rest is read once the run has ended.
 * @public
 */
export interface VitestListCollector {
  readonly reporter: Reporter
  /** The tests that would run (not the skipped, todo or filtered ones), by project, file and declaration. */
  tests(): readonly VitestListedTest[]
  /** The lines `vitest list` prints, one per test in `tests()`' order (`formatCollectedAsString`, L317-L331). */
  lines(): readonly string[]
  /** What the files that failed to collect failed with: a run with any lists nothing (`processCollected`). */
  errors(): readonly { readonly file: string; readonly error: SerializedError }[]
}

interface Collected {
  readonly info: FileInfo
  tasks: readonly TaskNode[]
  /** The file's nodes by id, made when a test is first added while it ran; `tasks` is read again from it as the file ends. */
  grown: Map<TaskId, TaskNode> | undefined
  failed: readonly SerializedError[]
  /** What each task would do (`queued`, `skip`, `todo`): a collect-only run reports it as the result. */
  readonly states: Map<TaskId, string>
}

interface ListEntry {
  readonly test: VitestListedTest
  readonly path: string
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * Folds a collect-only run's events into the list. A test is listed when it would run
 * (`test.result().state !== 'skipped'`, L282, L304): its mode is `run`.
 * @public
 */
export function createVitestList(options: VitestListOptions): VitestListCollector {
  const files = new Map<TaskId, Collected>()
  const reporter: Reporter = {
    name: 'vitest-list',
    'run:start': () => files.clear(),
    'file:collected': (info, event) => {
      files.set(info.fileId, {
        info,
        tasks: event.tasks,
        grown: undefined,
        failed: [],
        states: new Map(),
      })
    },
    // The added tests and their parents' new copies; `tasks` waits for the file's end.
    'tasks:added': (info, event, parents) => {
      const file = files.get(info.fileId)
      if (file === undefined) return
      file.grown ??= new Map(file.tasks.map((task) => [task.id, task]))
      for (const task of event.tasks) file.grown.set(task.id, task)
      for (const parent of parents) file.grown.set(parent.id, parent)
    },
    'task:end': (task, event) => {
      files.get(task.fileId)?.states.set(task.id, event.result.state)
    },
    'file:end': (result) => {
      const file = files.get(result.file.fileId) ?? {
        info: result.file,
        tasks: [],
        grown: undefined,
        failed: [],
        states: new Map(),
      }
      if (file.grown !== undefined) {
        file.tasks = treeOrder(file.grown, result.file.fileId)
        file.grown = undefined
      }
      file.failed = result.state === 'fail' ? result.errors : []
      files.set(result.file.fileId, file)
    },
  }
  /** What one file lists: the tests that would run, each with its name from the project. */
  const entryFor = ({ info, tasks, states }: Collected): ListEntry[] => {
    const index = info.projectIndex ?? 0
    const file = join(options.roots[index] ?? options.roots[0] ?? '', info.path)
    const projectName = options.projectNames[index] ?? ''
    return tasks.flatMap((task) => {
      // `test.result().state === 'skipped'` is left out: a test that would run is `queued`.
      const state = states.get(task.id)
      if (task.type !== 'test' || (state === undefined ? task.mode !== 'run' : state !== 'queued'))
        return []
      const test: VitestListedTest = {
        name: task.fullName.join(' > '),
        file,
        ...(projectName === '' ? {} : { projectName }),
        ...(options.includeTaskLocation && task.location !== null
          ? { location: { line: task.location.line, column: task.location.column } }
          : {}),
      }
      return [{ test, path: info.path }]
    })
  }
  /** Every file in the project's order, then by path: sorted once, after the run. */
  const sorted = (): Collected[] =>
    [...files.values()].sort(
      (a, b) =>
        (a.info.projectIndex ?? 0) - (b.info.projectIndex ?? 0) || byText(a.info.path, b.info.path),
    )
  const listed = (): ListEntry[] => sorted().flatMap(entryFor)
  return {
    reporter,
    tests: () => listed().map(({ test }) => test),
    // `[project] ` + the file's name from its project (`test.module.task.name`) + ` > ` + the full name.
    lines: () =>
      listed().map(
        ({ test, path }) =>
          `${test.projectName === undefined ? '' : `[${test.projectName}] `}${path} > ${test.name}`,
      ),
    errors: () =>
      sorted().flatMap(({ info, failed }) => failed.map((error) => ({ file: info.path, error }))),
  }
}

/**
 * One file as `--filesOnly` lists it.
 * @public
 */
export interface VitestListedFile {
  readonly file: string
  readonly projectName?: string
}

/**
 * The lines of `--filesOnly`: the file from `from` (`options.root || process.cwd()`), after
 * `[project] ` (`formatFilesAsString`, L324-L333).
 * @public
 */
export function fileLines(files: readonly VitestListedFile[], from: string): string[] {
  return files.map(
    (file) =>
      `${file.projectName === undefined ? '' : `[${file.projectName}] `}${relative(from, file.file)}`,
  )
}
