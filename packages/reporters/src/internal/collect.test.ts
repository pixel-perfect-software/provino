// The collector over tests a file adds while it runs (`tasks:added`): the tree is copied once and
// grows in place, an added test is known at once, and the tests are in their suites' order when
// the file ends.
import type {
  FileInfo,
  FileResult,
  FileTask,
  SuiteTask,
  TaskId,
  TaskNode,
  TestTask,
} from '@provino/types'
import { describe, expect, it } from 'provino'
import { createCollector } from './collect.ts'

const id = (name: string): TaskId => name as TaskId
const base = { fileId: id('f'), mode: 'run', location: null, tags: [], meta: {} } as const
const info: FileInfo = { fileId: id('f'), path: 'a.test.ts', project: 'p' }

function suite(name: string, children: readonly string[]): SuiteTask {
  return {
    ...base,
    id: id(name),
    parentId: id('f'),
    type: 'suite',
    name,
    children: children.map(id),
    each: false,
    concurrent: false,
    shuffle: false,
  }
}

function test(name: string, parent: string): TestTask {
  return {
    ...base,
    id: id(name),
    parentId: id(parent),
    type: 'test',
    name,
    fullName: [parent, name],
    dupIndex: 0,
    each: false,
    concurrent: false,
    expectFail: false,
    timeoutMs: 5000,
    retry: 0,
    repeats: 0,
  }
}

const fileNode: FileTask = {
  ...base,
  id: id('f'),
  parentId: null,
  type: 'file',
  name: 'a.test.ts',
  path: 'a.test.ts',
  projectName: 'p',
  children: [id('a'), id('b')],
}

const result: FileResult = {
  file: info,
  state: 'pass',
  durationMs: 1,
  errors: [],
} as unknown as FileResult

describe('the collector and tests added while a file runs', () => {
  it('grows one tree in place and lists each added test in its suite once the file ends', () => {
    const { record, handlers } = createCollector({ cwd: '/' })
    const collected: TaskNode[] = [
      fileNode,
      suite('a', ['a1']),
      test('a1', 'a'),
      suite('b', ['b1']),
      test('b1', 'b'),
    ]
    handlers['file:collected'](info, {
      type: 'file-collect-end',
      fileId: id('f'),
      tasks: collected,
      errors: [],
      t: 0,
    })
    const add = (name: string, parent: string, children: readonly string[]): void => {
      handlers['tasks:added'](
        info,
        { type: 'tasks-added', fileId: id('f'), tasks: [test(name, parent)], t: 1 },
        [suite(parent, children)],
      )
    }
    add('a2', 'a', ['a1', 'a2'])
    const entry = record.files.get(id('f'))
    const tree = entry?.tasks
    add('b2', 'b', ['b1', 'b2'])
    add('a3', 'a', ['a1', 'a2', 'a3'])
    expect(entry?.tasks).toBe(tree)
    expect(collected).toHaveLength(5)
    expect(entry?.tests.has(id('a3'))).toBe(true)
    const a = entry?.tasks.find((task) => task.id === 'a')
    expect(a?.type === 'suite' ? a.children : []).toEqual(['a1', 'a2', 'a3'])
    handlers['file:end'](result)
    expect([...(entry?.tests.keys() ?? [])]).toEqual(['a1', 'a2', 'a3', 'b1', 'b2'])
  })
})
