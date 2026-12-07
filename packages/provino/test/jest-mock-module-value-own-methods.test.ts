// A mock that is a module's whole value under `provino jest`: an automock of a module whose value
// is a function, and a factory that returns `jest.fn()`. Babel's wildcard interop copies own keys
// only, so the mock's methods must be its own properties, as jest-mock's are. Held to the run Jest
// 30.5.2 recorded (`module/mock-module-value-own-methods`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-mock-module-value-own-methods')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/mock-module-value-own-methods: a module value that is a mock keeps its methods through the wildcard interop', async () => {
  const id = 'module/mock-module-value-own-methods'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
