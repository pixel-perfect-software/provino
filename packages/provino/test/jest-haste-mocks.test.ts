// A file under any `__mocks__` directory below the roots, not only `<rootDir>/__mocks__`, is the
// manual mock of its path under `__mocks__` under `provino jest`, as Jest's haste map registers it.
// Held to the runs Jest 30.5.2 recorded: `resolve/haste-mock-dirs` (a deep subpath of a package that
// is not installed, a name an installed package has, a mock beside a user module, a directory's
// `index`, a relative require that stays real, and `jest.unmock`) and `resolve/haste-mock-duplicate`
// (two files with one name: the warning, and one of them served), `resolve/haste-mock-esm` (an ES
// module's import gets no `__mocks__` file without a mock call; a file run as CommonJS does) and
// `resolve/haste-mock-self` (a manual mock that requires its own name gets the real package).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-haste-mocks')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('resolve/haste-mock-dirs: a file under any __mocks__ directory is the mock of its name', async () => {
  const id = 'resolve/haste-mock-dirs'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})

it('resolve/haste-mock-duplicate: a mock name two files share warns as Jest does', async () => {
  const id = 'resolve/haste-mock-duplicate'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})

it('resolve/haste-mock-esm: an ES module gets no __mocks__ file without a mock call', async () => {
  const id = 'resolve/haste-mock-esm'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})

it('resolve/haste-mock-self: a manual mock that requires its own name gets the real package', async () => {
  const id = 'resolve/haste-mock-self'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
