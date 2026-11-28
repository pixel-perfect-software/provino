// B25g: `vitestShuffle` (`core.shuffle`) against Vitest 5.0.5's own `shuffle`
// (`@vitest/utils`, reached from `vitest`) applied the way its runner applies it (`run.ts`
// L899-L915 over `partitionSuiteChildren`): the generator and the grouping are held to the real
// package over many seeds and layouts, and the recordings (`cli/vitest-shuffle-*`) hold the whole.
import { describe, expect, it } from 'provino'
import { importFromVitest } from '../internal/from-vitest.ts'
import { vitestShuffle } from './shuffle.ts'

interface Node {
  readonly name: string
  readonly type: 'test' | 'suite'
  readonly concurrent: boolean | undefined
}

type Shuffle = <T>(array: T[], seed?: number) => T[]
let realShuffle: Shuffle | undefined
async function real(): Promise<Shuffle> {
  realShuffle ??= (await importFromVitest('@vitest/utils/helpers')).shuffle as Shuffle
  return realShuffle
}

/** A test's `concurrent` as its Vitest task has it: set only when true (`suite.ts` L397). */
const taskConcurrent = (node: Node): boolean | undefined =>
  node.type === 'test' && node.concurrent === false ? undefined : node.concurrent

/** What Vitest's runner does to `tasks` with `suite.shuffle` on. */
function runnerOrder(tasks: readonly Node[], seed: number, shuffle: Shuffle): string[] {
  const groups: Node[][] = []
  let group: Node[] = []
  for (const task of tasks) {
    if (group.length === 0 || taskConcurrent(task) === taskConcurrent(group[0] as Node)) {
      group.push(task)
    } else {
      groups.push(group)
      group = [task]
    }
  }
  if (group.length > 0) groups.push(group)
  return groups.flatMap((tasksGroup) => {
    if (taskConcurrent(tasksGroup[0] as Node) === true) return tasksGroup.map((task) => task.name)
    const suites = tasksGroup.filter((task) => task.type === 'suite')
    const tests = tasksGroup.filter((task) => task.type === 'test')
    return shuffle<Node[]>([suites, tests], seed)
      .flatMap((list) => shuffle(list, seed))
      .map((task) => task.name)
  })
}

const LAYOUTS: readonly (readonly Node[])[] = [
  [],
  [{ name: 'a', type: 'test', concurrent: undefined }],
  ['t', 's', 't', 't', 's', 't', 't', 't'].map((kind, index) => ({
    name: `n${index}`,
    type: kind === 's' ? 'suite' : 'test',
    concurrent: undefined,
  })),
  [
    { name: 'a1', type: 'test', concurrent: undefined },
    { name: 'c1', type: 'test', concurrent: true },
    { name: 'c2', type: 'test', concurrent: true },
    { name: 'd1', type: 'suite', concurrent: undefined },
    { name: 'a2', type: 'test', concurrent: undefined },
    { name: 'd2', type: 'suite', concurrent: false },
    { name: 'a3', type: 'test', concurrent: undefined },
    { name: 'c3', type: 'suite', concurrent: true },
    { name: 'a4', type: 'test', concurrent: undefined },
  ],
  // A test given `{ concurrent: false }` is no concurrent test: it groups with the plain ones.
  [
    { name: 'a1', type: 'test', concurrent: undefined },
    { name: 'a2', type: 'test', concurrent: false },
    { name: 'c1', type: 'test', concurrent: true },
    { name: 's1', type: 'test', concurrent: false },
    { name: 'c2', type: 'test', concurrent: true },
    { name: 'a3', type: 'test', concurrent: undefined },
    { name: 'a4', type: 'test', concurrent: false },
    { name: 'd1', type: 'suite', concurrent: undefined },
  ],
]

const MIXED = LAYOUTS[2] ?? []

describe('vitestShuffle', () => {
  it('orders a suite as Vitest 5.0.5 orders it, over many seeds and layouts', async () => {
    const shuffle = await real()
    for (const layout of LAYOUTS) {
      for (const seed of [0, 1, 7, 42, 1337, -5, 2 ** 31, 1.5, 1_700_000_000_000]) {
        const items = layout.map((node) => ({ ...node }))
        const names = vitestShuffle(seed)(items).map((node) => node.name)
        expect(names, `seed ${seed}`).toEqual(runnerOrder(layout, seed, shuffle))
      }
    }
  })

  it('reorders in place and returns the same array', () => {
    const items = MIXED.map((node) => ({ ...node }))
    expect(vitestShuffle(42)(items)).toBe(items)
  })

  it('keeps no state between calls: the same seed gives the same order every time', () => {
    const shuffle = vitestShuffle(42)
    const first = shuffle(MIXED.map((node) => ({ ...node }))).map((n) => n.name)
    const second = shuffle(MIXED.map((node) => ({ ...node }))).map((n) => n.name)
    expect(second).toEqual(first)
  })
})
