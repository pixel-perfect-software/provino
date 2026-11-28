// B25g: `vitestFileOrder` against Vitest 5.0.5's own `shuffle` (`@vitest/utils`, reached from `vitest`):
// `RandomSequencer.sort` is `shuffle(files, seed)` over the files as found. The whole run is held to
// the recordings (`cli/vitest-shuffle-*`) by `provino`'s `vitest-shuffle.test.ts`.

import type { ScheduleInput } from '@provino/types'
import { describe, expect, it } from 'provino'
import { importFromVitest } from '../internal/from-vitest.ts'
import { vitestFileOrder, vitestSequenceOf } from './file-order.ts'

describe('vitestFileOrder', () => {
  it('is Vitest 5.0.5 `shuffle(files, seed)` over the files as given', async () => {
    const shuffle = (await importFromVitest('@vitest/utils/helpers')).shuffle as <T>(
      array: T[],
      seed?: number,
    ) => T[]
    const files = ['a.test.ts', 'b.test.ts', 'c/d.test.ts', 'e.test.ts', 'f.test.ts'].map(
      (path): ScheduleInput => ({ path, project: 'p', sizeBytes: 1 }),
    )
    for (const seed of [0, 3, 42, 99999]) {
      expect(vitestFileOrder(seed)(files)).toEqual(shuffle([...files], seed))
    }
    expect(files.map((file) => file.path)).toEqual([
      'a.test.ts',
      'b.test.ts',
      'c/d.test.ts',
      'e.test.ts',
      'f.test.ts',
    ])
  })
})

describe('vitestSequenceOf', () => {
  it('reads which of files and tests shuffle and the seed, drawing one when none is given', () => {
    expect(vitestSequenceOf({ shuffle: true, seed: 5 })).toEqual({
      files: true,
      tests: true,
      seed: 5,
    })
    expect(vitestSequenceOf({ shuffle: { files: true } }).tests).toBe(false)
    expect(vitestSequenceOf({ shuffle: { tests: true } }).files).toBe(false)
    expect(vitestSequenceOf(undefined)).toMatchObject({ files: false, tests: false })
    expect(typeof vitestSequenceOf({}).seed).toBe('number')
  })
})
