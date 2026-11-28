// Vitest 5.0.5's shuffle (`sequence.shuffle`, `sequence.seed`) as `core.shuffle`: what the runner does
// to a suite's children (`runtime/runner/run.ts` L899-L915, `runSuite`) over `@vitest/utils`'
// `shuffle` (`random.ts`, the package's one vendored copy: `Math.sin` of the seed, the seed going up
// one at each swap).
//
// Per suite, children that are consecutive and equally concurrent (`partitionSuiteChildren`,
// `runtime/runner/utils/suite.ts` L6-L22, compared with `===`) form a group. A concurrent group runs
// as it is. Any other group splits into its suites and its tests; the two lists are shuffled as a
// pair, then each list on its own, each call with the same seed (the seed is passed by value, so no
// call sees another's advance). Unlike Jest's generator, nothing here is shared between calls.
// D115: compat. The neutral run has no shuffle; there is no faster way to give Vitest's order.
import { shuffle } from '../vendor/vitest-utils/random.ts'

/** What `core` hands the shuffle: a suite's children, a node being a suite (or the file) or a test. */
interface ShuffleNode {
  readonly type?: unknown
  readonly concurrent?: unknown
}

/**
 * `concurrent` as Vitest's task has it, for grouping: a test is concurrent or `undefined` (a test the
 * code did not mark has no `concurrent` on its task), a suite keeps `true`, `false` or `undefined`.
 */
function concurrentOf(node: ShuffleNode): boolean | undefined {
  if (node.type === 'test') return node.concurrent === true ? true : undefined
  return typeof node.concurrent === 'boolean' ? node.concurrent : undefined
}

/**
 * `core.shuffle` for the Vitest dialect: the shuffle of one file under the run's seed. The function
 * it returns reorders a suite's children in place, as Vitest's runner orders them as it runs them.
 * @public
 */
export function vitestShuffle(seed: number): <T>(items: T[]) => T[] {
  return <T>(items: T[]): T[] => {
    const ordered: T[] = []
    let group: T[] = []
    const flush = (): void => {
      if (group.length === 0) return
      if (concurrentOf(group[0] as ShuffleNode) === true) {
        ordered.push(...group)
      } else {
        const suites = group.filter((node) => (node as ShuffleNode).type !== 'test')
        const tests = group.filter((node) => (node as ShuffleNode).type === 'test')
        const lists = shuffle<T[]>([suites, tests], seed)
        for (const list of lists) ordered.push(...shuffle(list, seed))
      }
      group = []
    }
    for (const node of items) {
      if (
        group.length > 0 &&
        concurrentOf(node as ShuffleNode) !== concurrentOf(group[0] as ShuffleNode)
      ) {
        flush()
      }
      group.push(node)
    }
    flush()
    items.splice(0, items.length, ...ordered)
    return items
  }
}
