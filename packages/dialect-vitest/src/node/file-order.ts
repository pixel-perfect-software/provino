// Vitest 5.0.5's `sequence` as `resolveConfig` reads it (resolveConfig.ts L834-L845), and the random
// file order (`sequence.shuffle.files`): `RandomSequencer.sort` (`node/sequencers/RandomSequencer.ts`)
// is `shuffle(files, sequence.seed)` over the files as the glob found them, with no sort by size or
// history. The orchestrator takes it as a `Sequencer['sort']` (`RunProjectOptions.fileOrder`).
// D115: compat. A shuffle of paths is as fast as it gets; only the generator is Vitest's.
import type { ScheduleInput } from '@provino/types'
import { shuffle } from '../vendor/vitest-utils/random.ts'
import { isRec } from './util.ts'

/**
 * What `test.sequence` says about shuffling: whether files and tests shuffle (`shuffle: true` is
 * both, an object says each) and the seed, `Date.now()` (drawn once, as Vitest does) when none is
 * given.
 * @public
 */
export function vitestSequenceOf(sequence: unknown): {
  readonly files: boolean
  readonly tests: boolean
  readonly seed: number
} {
  const given = isRec(sequence) ? sequence : {}
  const { shuffle: option } = given
  return {
    files: option === true || (isRec(option) && option.files === true),
    tests: option === true || (isRec(option) && option.tests === true),
    seed: typeof given.seed === 'number' ? given.seed : Date.now(),
  }
}

/**
 * The order a `sequence.shuffle.files` run queues a project's files in, under `seed`: the files in
 * discovery order (sorted), shuffled with Vitest's generator.
 * @public
 */
export function vitestFileOrder(
  seed: number,
): (files: readonly ScheduleInput[]) => readonly ScheduleInput[] {
  return (files) => shuffle([...files], seed)
}
