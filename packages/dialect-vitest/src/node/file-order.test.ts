// B25g: `vitestFileOrder` against Vitest 5.0.5's own `shuffle` (`@vitest/utils`, reached from `vitest`):
// `RandomSequencer.sort` is `shuffle(files, seed)` over the files as found. The whole run is held to
// the recordings (`cli/vitest-shuffle-*`) by `provino`'s `vitest-shuffle.test.ts`.
import { describe, expect, it } from 'provino'
import { importFromVitest } from '../internal/from-vitest.ts'
import { vitestFileOrder } from './file-order.ts'

describe('vitestFileOrder', () => {
  it('is Vitest 5.0.5 `shuffle(files, seed)` over the paths as given', async () => {
    const shuffle = (await importFromVitest('@vitest/utils/helpers')).shuffle as <T>(
      array: T[],
      seed?: number,
    ) => T[]
    const paths = ['a.test.ts', 'b.test.ts', 'c/d.test.ts', 'e.test.ts', 'f.test.ts']
    for (const seed of [0, 3, 42, 99999]) {
      expect(vitestFileOrder(seed)(paths)).toEqual(shuffle([...paths], seed))
    }
    expect(paths).toEqual(['a.test.ts', 'b.test.ts', 'c/d.test.ts', 'e.test.ts', 'f.test.ts'])
  })
})
