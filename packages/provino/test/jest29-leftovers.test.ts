// A project written for Jest 29 under `provino jest` (D249): the matcher aliases Jest 30 removed and
// a snapshot file with Jest 29's guide link in its header. Jest 30.5.2 fails both (its `expect` has no
// aliases, and `@jest/snapshot-utils` reads the old link as an outdated header), so these hold a
// leniency of Provino's own (DV242), not a recording: nothing here runs real Jest.
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'provino'
import { spawnCli } from './support.ts'

const made: string[] = []
afterAll(async () => {
  await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tree(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'provino-jest29-')))
  made.push(dir)
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true })
    await writeFile(join(dir, name), text)
  }
  return dir
}

const BASE = { 'package.json': '{"type":"commonjs"}\n' }

interface Results {
  readonly numPassedTests: number
  readonly numFailedTests: number
}

async function run(dir: string, args: readonly string[]) {
  const ended = await spawnCli(
    ['jest', '--no-cache', '--json', '--outputFile=results.json', ...args],
    {
      cwd: dir,
    },
  )
  const results = JSON.parse(await readFile(join(dir, 'results.json'), 'utf8')) as Results
  return { code: ended.code, stderr: ended.stderr, results }
}

const ALIASES = `const { stripVTControlCharacters } = require('node:util')
const called = () => { const fn = jest.fn(); fn('a'); fn('b'); return fn }
const returned = () => { const fn = jest.fn((n) => n); fn(1); fn(2); return fn }
const never = () => jest.fn()
const failure = (run) => {
  try { run() } catch (error) { return stripVTControlCharacters(error.message) }
  throw new Error('it did not fail')
}

test('toBeCalled', () => { expect(called()).toBeCalled(); expect(never()).not.toBeCalled() })
test('toBeCalledTimes', () => { expect(called()).toBeCalledTimes(2); expect(called()).not.toBeCalledTimes(1) })
test('toBeCalledWith', () => { expect(called()).toBeCalledWith('a'); expect(called()).not.toBeCalledWith('c') })
test('lastCalledWith', () => { expect(called()).lastCalledWith('b'); expect(called()).not.lastCalledWith('a') })
test('nthCalledWith', () => { expect(called()).nthCalledWith(1, 'a'); expect(called()).not.nthCalledWith(2, 'a') })
test('toReturn', () => { expect(returned()).toReturn(); expect(never()).not.toReturn() })
test('toReturnTimes', () => { expect(returned()).toReturnTimes(2); expect(returned()).not.toReturnTimes(1) })
test('toReturnWith', () => { expect(returned()).toReturnWith(1); expect(returned()).not.toReturnWith(3) })
test('lastReturnedWith', () => { expect(returned()).lastReturnedWith(2); expect(returned()).not.lastReturnedWith(1) })
test('nthReturnedWith', () => { expect(returned()).nthReturnedWith(1, 1); expect(returned()).not.nthReturnedWith(2, 1) })
test('toThrowError', () => {
  expect(() => { throw new Error('boom') }).toThrowError('boom')
  expect(() => { throw new Error('boom') }).toThrowError(/bo/)
  expect(() => {}).not.toThrowError()
})
test('.resolves and .rejects', async () => {
  await expect(Promise.resolve(called())).resolves.toBeCalledTimes(2)
  await expect(Promise.resolve(returned())).resolves.not.toReturnTimes(1)
  await expect(Promise.reject(new Error('boom'))).rejects.toThrowError('boom')
  await expect(Promise.reject(new Error('boom'))).rejects.not.toThrowError('other')
})
test('a failure names the alias, as Jest 29 printed it', async () => {
  expect(failure(() => expect(never()).toBeCalled())).toMatch(/^expect\\(jest\\.fn\\(\\)\\)\\.toBeCalled\\(\\)/)
  expect(failure(() => expect(called()).not.toBeCalledTimes(2))).toMatch(/^expect\\(jest\\.fn\\(\\)\\)\\.not\\.toBeCalledTimes\\(expected\\)/)
  expect(failure(() => expect(() => {}).toThrowError())).toMatch(/^expect\\(received\\)\\.toThrowError\\(\\)/)
  let rejected = ''
  try {
    await expect(Promise.reject(new Error('boom'))).rejects.toThrowError('nope')
  } catch (error) {
    rejected = stripVTControlCharacters(error.message)
  }
  expect(rejected).toMatch(/^expect\\(received\\)\\.rejects\\.toThrowError\\(expected\\)/)
})
`

describe('the matcher aliases Jest 30 removed', () => {
  it('each passes, fails under .not, and works under .resolves and .rejects, as in Jest 29', async () => {
    const dir = await tree({ ...BASE, 'aliases.test.js': ALIASES })
    const { code, stderr, results } = await run(dir, ['--ci'])
    expect(
      { code, passed: results.numPassedTests, failed: results.numFailedTests },
      stderr,
    ).toEqual({
      code: 0,
      passed: 13,
      failed: 0,
    })
  })
})

const OLD_HEADER = '// Jest Snapshot v1, https://goo.gl/fbAQLP'
const HEADER = '// Jest Snapshot v1, https://jestjs.io/docs/snapshot-testing'
const SNAP = '__snapshots__/a.test.js.snap'
const snap = (header: string, entries: string): string => `${header}\n\n${entries}\n`
const ONE = 'exports[`x 1`] = `1`;'
const TWO = 'exports[`y 1`] = `2`;'
const TEST_X = "test('x', () => { expect(1).toMatchSnapshot() })\n"
const TEST_Y = "test('y', () => { expect(2).toMatchSnapshot() })\n"

describe("a snapshot file with Jest 29's guide link in its header", () => {
  it('is read under --ci, and a run that writes nothing leaves it as it is', async () => {
    const text = snap(OLD_HEADER, ONE)
    const dir = await tree({ ...BASE, 'a.test.js': TEST_X, [SNAP]: text })
    const { code, stderr, results } = await run(dir, ['--ci'])
    expect({ code, passed: results.numPassedTests }).toEqual({ code: 0, passed: 1 })
    expect(await readFile(join(dir, SNAP), 'utf8')).toBe(text)
  })

  it('is written with the current header when a new snapshot is added', async () => {
    const dir = await tree({ ...BASE, 'a.test.js': TEST_X + TEST_Y, [SNAP]: snap(OLD_HEADER, ONE) })
    const { code, stderr, results } = await run(dir, ['--ci=false'])
    expect({ code, passed: results.numPassedTests }).toEqual({ code: 0, passed: 2 })
    expect(await readFile(join(dir, SNAP), 'utf8')).toBe(snap(HEADER, `${ONE}\n\n${TWO}`))
  })

  it('is written with the current header under -u', async () => {
    const dir = await tree({ ...BASE, 'a.test.js': TEST_X, [SNAP]: snap(OLD_HEADER, ONE) })
    const { code, stderr } = await run(dir, ['--ci', '-u'])
    expect(code).toBe(0)
    expect(await readFile(join(dir, SNAP), 'utf8')).toBe(snap(HEADER, ONE))
  })

  it('another version is still an outdated header', async () => {
    const text = snap('// Jest Snapshot v2, https://goo.gl/fbAQLP', ONE)
    const dir = await tree({ ...BASE, 'a.test.js': TEST_X, [SNAP]: text })
    const { code, stderr } = await run(dir, ['--ci'])
    expect(code).toBe(1)
    expect(stderr).toContain('Outdated snapshot')
    expect(await readFile(join(dir, SNAP), 'utf8')).toBe(text)
  })
})
