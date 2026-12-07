// A file's nodes in the order `file-collect-end` lists them, once tests were added while it ran:
// the file node first and each node before its children, children in order (a walk down from the
// file node). The dispatch hands only the added tests and their parents' new copies, so the order
// is read again from the nodes once, when the file ends, not rebuilt for each addition.
import type { TaskId, TaskNode } from '@provino/types'

/**
 * Every node reachable from the file node `fileId`, parents before children in declaration
 * order, then any node the walk didn't reach, in the map's order.
 * @internal
 */
export function treeOrder(nodes: ReadonlyMap<TaskId, TaskNode>, fileId: TaskId): TaskNode[] {
  const out: TaskNode[] = []
  const seen = new Set<TaskId>()
  const stack: TaskNode[] = []
  const root = nodes.get(fileId)
  if (root !== undefined) stack.push(root)
  while (stack.length > 0) {
    const node = stack.pop() as TaskNode
    if (seen.has(node.id)) continue
    seen.add(node.id)
    out.push(node)
    if (node.type === 'test') continue
    for (let index = node.children.length - 1; index >= 0; index--) {
      const child = nodes.get(node.children[index] as TaskId)
      if (child !== undefined && !seen.has(child.id)) stack.push(child)
    }
  }
  for (const node of nodes.values()) if (!seen.has(node.id)) out.push(node)
  return out
}
