// A project config with `automock: true` under `provino jest`: every module a test file requires
// (or a setup file does) is automocked unless it is unmocked, with no `jest.mock` call. Held to the
// run Jest 30.5.2 recorded (`module/automock-config`).
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, it } from 'provino'
import { assertMatchesGolden, provinoOn, WORK } from './recorded-run.ts'

const PARENT = join(WORK, 'jest-automock-config')

afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

it('module/automock-config: the config automocks every required module, a setup file included', async () => {
  const id = 'module/automock-config'
  assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
})
