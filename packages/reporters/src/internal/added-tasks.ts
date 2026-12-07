// A file's tree, kept by a reporter, taking the tests added while the file ran (`tasks:added`)
// without being copied or rebuilt for each event: each new task goes at the end and each parent is
// replaced where it stands. The list stays file node first and parents before children, and a walk
// down `children` from the file node (`testsInOrder`, the verbose list, the live tree) still
// meets an added test in its suite, after the suite's earlier children.
import type { FileTask, SuiteTask, TaskId, TaskNode } from '@provino/types'

/** A tree a reporter owns, and where each of its nodes is in it. */
export interface GrowingTree {
  readonly tasks: TaskNode[]
  readonly at: Map<TaskId, number>
}

/** `tasks` copied once, with each node's place: the one walk of the tree an addition costs. */
export function growingTree(tasks: readonly TaskNode[]): GrowingTree {
  const at = new Map<TaskId, number>()
  tasks.forEach((task, index) => {
    at.set(task.id, index)
  })
  return { tasks: [...tasks], at }
}

/** Adds an event's tasks to `tree`, then puts each parent's new copy in place of the old. */
export function addToTree(
  tree: GrowingTree,
  added: readonly TaskNode[],
  parents: readonly (FileTask | SuiteTask)[],
): void {
  for (const task of [...added, ...parents]) {
    const index = tree.at.get(task.id)
    if (index === undefined) {
      tree.at.set(task.id, tree.tasks.length)
      tree.tasks.push(task)
    } else tree.tasks[index] = task
  }
}
