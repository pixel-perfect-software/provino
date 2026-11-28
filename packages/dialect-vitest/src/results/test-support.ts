// The run builders `reporters.test.ts` and `json.test.ts` share: tasks, results and a file of the
// real types, for driving a reporter by hand. Tests only.
import type { FileInfo, FileTask, SuiteTask, TaskId, TaskResult, TestTask } from '@provino/types'

export const id = (text: string): TaskId => text as TaskId

const baseOf = (fileId: TaskId) =>
  ({ fileId, mode: 'run', location: null, tags: [], meta: {} }) as const

/** A file of the run, its id `f` unless given. */
export function fileInfo(path: string, extra: Partial<FileInfo> = {}): FileInfo {
  return { fileId: id('f'), path, project: '', projectIndex: 0, ...extra }
}

export function fileTask(info: FileInfo, children: readonly TaskId[]): FileTask {
  return {
    ...baseOf(info.fileId),
    id: info.fileId,
    parentId: null,
    name: info.path,
    type: 'file',
    path: info.path,
    projectName: info.project,
    children: [...children],
  }
}

export function suiteTask(
  suiteId: string,
  name: string,
  children: readonly TaskId[],
  extra: Partial<SuiteTask> = {},
): SuiteTask {
  return {
    ...baseOf(id('f')),
    id: id(suiteId),
    parentId: id('f'),
    name,
    type: 'suite',
    children: [...children],
    each: false,
    concurrent: false,
    shuffle: false,
    ...extra,
  }
}

export function testTask(
  testId: string,
  name: string,
  fullName: readonly string[],
  extra: Partial<TestTask> = {},
): TestTask {
  return {
    ...baseOf(id('f')),
    id: id(testId),
    parentId: id('s'),
    name,
    type: 'test',
    fullName: [...fullName],
    dupIndex: 0,
    each: false,
    concurrent: false,
    expectFail: false,
    timeoutMs: 5000,
    retry: 0,
    repeats: 0,
    ...extra,
  }
}

export function taskResult(
  state: TaskResult['state'],
  errors: TaskResult['errors'] = [],
  extra: Partial<TaskResult> = {},
): TaskResult {
  return {
    state,
    durationMs: 1500,
    startTime: 0,
    errors,
    retryErrors: [],
    attempts: 1,
    repeatIndex: 0,
    assertions: 0,
    passingAssertions: 0,
    ...extra,
  }
}
