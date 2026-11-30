import { describe, expect, test } from 'provino'
import { HarnessError } from '../errors.ts'
import type { Fixture, FixtureManifest } from '../fixture.ts'
import { fixtureSerialReason, serialReason } from './record-plan.ts'

const base: FixtureManifest = { description: 'a fixture', runners: ['jest', 'vitest'] }

describe('serialReason', () => {
  test('a fixture with nothing time-dependent may share the machine', () => {
    expect(serialReason(base, ["it('adds', () => expect(1 + 1).toBe(2))"])).toBeUndefined()
  })

  test('a watch session and a git repository run alone, each under its own category', () => {
    const watch = { argv: [], tty: true, steps: [], capture: [] }
    expect(serialReason({ ...base, watch } as unknown as FixtureManifest, [])).toBe('watch')
    expect(serialReason({ ...base, scm: { steps: [] } } as unknown as FixtureManifest, [])).toBe(
      'scm',
    )
  })

  test.each([
    'setTimeout(done, 5)',
    'setInterval(tick, 1)',
    'setImmediate(next)',
    'const t = Date.now()',
    'performance.now()',
    'process.hrtime.bigint()',
    'new Date(0)',
    'jest.setTimeout(10)',
    'it("x", fn, { timeout: 50 })',
    'await sleep(10)',
    'it("slow", async () => { await work() }, 500)',
    'test("slow", fn, 20)',
    'beforeEach(async () => { await work() }, 100)',
    'afterAll(cleanup, 1000)',
    'jest.retryTimes(2)',
    'module.exports = { slowTestThreshold: 1 }',
  ])('a file with %s runs alone', (text) => {
    expect(serialReason(base, ['// header', text])).toBe('timing')
  })

  test('a timeout in the manifest runs alone', () => {
    const manifest = {
      ...base,
      config: { vitest: { test: { testTimeout: 20 } } },
    } as FixtureManifest
    expect(serialReason(manifest, [])).toBe('timing')
  })
})

describe('fixtureSerialReason', () => {
  test('a file the fixture lists but cannot be read is an error naming the fixture', async () => {
    const fixture: Fixture = {
      dir: '/nonexistent/provino-record-plan',
      id: 'area/behaviour',
      manifest: base,
      files: ['gone.test.ts'],
    }
    const error = await fixtureSerialReason(fixture).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as HarnessError).message).toContain('area/behaviour')
    expect((error as HarnessError).message).toContain('gone.test.ts')
  })
})
