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
// A suite whose own `shuffle` option is `false` is never handed here (core skips it).
// D115: compat. The neutral run has no shuffle; there is no faster way to give Vitest's order.
import type { ShuffleFactory, ShuffleItem } from '@provino/types'
import { shuffle } from '../vendor/vitest-utils/random.ts'

/**
 * `concurrent` as Vitest's task has it, for grouping: a test is concurrent or `undefined` (a test the
 * code did not mark has no `concurrent` on its task), a suite keeps `true`, `false` or `undefined`.
 */
function concurrentOf(node: ShuffleItem): boolean | undefined {
  if (node.type === 'test') return node.concurrent === true ? true : undefined
  return node.concurrent
}

/**
 * `core.shuffle` for the Vitest dialect: the shuffle of one file under the run's seed. The function
 * it returns reorders a suite's children in place, as Vitest's runner orders them as it runs them.
 * @public
 */
export const vitestShuffle: ShuffleFactory = (seed) => {
  return <T extends ShuffleItem>(items: T[]): T[] => {
    if (items.length < 2) return items
    const ordered: T[] = []
    let start = 0
    for (let end = 1; end <= items.length; end++) {
      const first = items[start] as T
      if (end < items.length && concurrentOf(items[end] as T) === concurrentOf(first)) continue
      const group = items.slice(start, end)
      start = end
      if (concurrentOf(first) === true) {
        for (const node of group) ordered.push(node)
        continue
      }
      const suites: T[] = []
      const tests: T[] = []
      for (const node of group) (node.type === 'test' ? tests : suites).push(node)
      for (const list of shuffle<T[]>([suites, tests], seed)) {
        for (const node of shuffle(list, seed)) ordered.push(node)
      }
    }
    for (let i = 0; i < ordered.length; i++) items[i] = ordered[i] as T
    return items
  }
}
