// `require.resolve(name, { paths })` through `provino jest`, held to the run Jest 30.5.2 recorded
// (`resolve/require-resolve-paths`): a name mapper rule answers first, each listed directory is a
// starting point of its own (a relative one taken from the requiring file's directory, and the
// directory itself searched for a bare name), and a miss names the paths.
import { describe, it } from 'provino'
import { assertMatchesGolden, provinoOn } from './recorded-run.ts'

describe('provino jest: require.resolve with paths', () => {
  it('resolve/require-resolve-paths: each listed directory is searched, and a miss names them', async () => {
    const id = 'resolve/require-resolve-paths'
    assertMatchesGolden(id, await provinoOn(id))
  })
})
