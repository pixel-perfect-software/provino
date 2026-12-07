// Constructors for the collector's suite nodes and file state, with the handles `LazyHost`
// exposes (Track 6: slots per suite, teardowns and a signal per file), and the tree helpers.
import type { FileHandle, RunMode, SuiteHandle, TaskId } from '@provino/types'
import type {
  FileState,
  InheritedOptions,
  JoinIndex,
  SuiteNode,
  TestNode,
  UserFn,
} from '../internal/model.ts'
import type { Site } from './location.ts'

interface SuiteInit {
  readonly type: 'file' | 'suite'
  readonly name: string
  readonly parent: SuiteNode | null
  readonly file: FileState
  readonly site: Site | null
  readonly declared: RunMode | undefined
  readonly conditionSkip: boolean
  readonly each: boolean
  readonly options: InheritedOptions
  readonly concurrent: boolean | undefined
  readonly shuffle?: boolean | undefined
  readonly body: UserFn | undefined
  readonly bodyArgs: readonly unknown[]
}

/** A new suite node and its `SuiteHandle`, registered in its file's `suites`. */
export function newSuiteNode(init: SuiteInit): SuiteNode {
  const handle: SuiteHandle = {
    name: init.name,
    parent: init.parent?.handle,
    file: init.file.handle,
    slots: new Map(),
  }
  const node: SuiteNode = {
    type: init.type,
    name: init.name,
    parent: init.parent,
    file: init.file,
    site: init.site,
    declared: init.declared,
    mode: init.declared ?? 'run',
    skipReason: init.conditionSkip
      ? 'condition'
      : init.declared === 'skip'
        ? 'modifier'
        : undefined,
    id: '' as TaskId,
    each: init.each,
    children: [],
    hooks: {
      beforeAll: [],
      beforeEach: [],
      afterEach: [],
      afterAll: [],
      aroundEach: [],
      aroundAll: [],
    },
    options: init.options,
    concurrent: init.concurrent,
    shuffle: init.shuffle,
    describeRetry: undefined,
    body: init.body,
    bodyArgs: init.bodyArgs,
    handle,
    task: undefined,
  }
  init.file.suites.set(handle, node)
  return node
}

/** A new file with its root suite. */
export function newFileState(path: string, relativePath: string, signal: AbortSignal): FileState {
  // The file, its root suite and their handles refer to each other. The getters read `root`, which
  // is assigned before anything calls them (`newSuiteNode` reads neither).
  const handle: FileHandle = {
    name: relativePath,
    get root(): SuiteHandle {
      return root.handle
    },
    slots: new Map(),
    teardowns: [],
    signal,
  }
  const file: FileState = {
    path,
    relativePath,
    get root(): SuiteNode {
      return root
    },
    handle,
    errors: [],
    collected: false,
    onCollected: [],
    lifecycle: undefined,
    suites: new WeakMap(),
  }
  const root = newSuiteNode({
    type: 'file',
    name: relativePath,
    parent: null,
    file,
    site: null,
    declared: undefined,
    conditionSkip: false,
    each: false,
    options: { tags: [], meta: {} },
    concurrent: undefined,
    body: undefined,
    bodyArgs: [],
  })
  return file
}

/** Whether a file is still collecting: registrations go into it, and `LazyHost` may change it. */
export function isOpen(file: FileState | undefined): file is FileState {
  return file !== undefined && !file.collected
}

/** Every node below `suite` in one list, depth first, parents before children. */
export function walk(suite: SuiteNode): Array<SuiteNode | TestNode> {
  const nodes: Array<SuiteNode | TestNode> = []
  const visit = (parent: SuiteNode): void => {
    for (const child of parent.children) {
      nodes.push(child)
      if (child.type !== 'test') visit(child)
    }
  }
  visit(suite)
  return nodes
}

/**
 * The file's `joinIndex`, made on the first registration it joins: one walk of the tree for its
 * suites and the full names of its tests, `except` the test being joined (it adds itself).
 */
export function joinIndexOf(file: FileState, except?: TestNode): JoinIndex {
  if (file.joinIndex !== undefined) return file.joinIndex
  const suites = new Map<unknown, SuiteNode>()
  const names = new Map<string, number>()
  for (const node of walk(file.root)) {
    if (node.type !== 'test') suites.set(node, node)
    else if (node !== except) {
      const key = node.fullName.join('\0')
      names.set(key, (names.get(key) ?? 0) + 1)
    }
  }
  file.joinIndex = { suites, names }
  return file.joinIndex
}
