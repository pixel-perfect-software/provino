// A workspace package's subpath that normal resolution misses (its `exports` leave it out, or the
// package is installed nowhere) resolves under `provino jest` from the package's own directory, as
// Jest's haste map registers every named package.json under `roots` outside node_modules and
// jest-resolve falls back to it. Held to the runs Jest 30.5.2 recorded: `resolve/haste-package-subpath`
// (a test file and a setup file, the bare name, a scoped name and an ignored directory) and
// `resolve/haste-package-duplicate` (two packages with one name: the warning, and no fallback), and
// `resolve/haste-package-duplicate-show-config` (`--showConfig` ends before the haste map: no warning).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-haste-packages')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('resolve/haste-package-subpath: a subpath the exports leave out comes from the workspace package, from a test file and a setup file', async () => {
  const id = 'resolve/haste-package-subpath'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})

it('resolve/haste-package-duplicate: a name two packages share warns as Jest does and gets no fallback', async () => {
  const id = 'resolve/haste-package-duplicate'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})

it('resolve/haste-package-duplicate-show-config: --showConfig crawls nothing, so no collision warning', async () => {
  const id = 'resolve/haste-package-duplicate-show-config'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
