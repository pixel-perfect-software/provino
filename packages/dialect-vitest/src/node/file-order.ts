// Vitest 5.0.5's random file order (`sequence.shuffle.files`): `RandomSequencer.sort`
// (`node/sequencers/RandomSequencer.ts`) is `shuffle(files, sequence.seed)` over the files as the
// glob found them, with no sort by size or history. The orchestrator takes it as a plain function
// over the project's paths (`RunProjectOptions.fileOrder`).
// D115: compat. A shuffle of paths is as fast as it gets; only the generator is Vitest's.
import { shuffle } from '../vendor/vitest-utils/random.ts'

/**
 * The order a `sequence.shuffle.files` run queues a project's files in, under `seed`. Given the paths
 * in discovery order (sorted), returns them shuffled with Vitest's generator.
 * @public
 */
export function vitestFileOrder(seed: number): (paths: readonly string[]) => readonly string[] {
  return (paths) => shuffle([...paths], seed)
}
