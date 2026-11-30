import { describe, expect, test } from 'provino'
import type { FixtureManifest } from '../fixture.ts'
import { serialReason } from './record-plan.ts'

const base: FixtureManifest = { description: 'a fixture', runners: ['jest', 'vitest'] }

describe('serialReason', () => {
  test('a fixture with nothing time-dependent may share the machine', () => {
    expect(serialReason(base, ["it('adds', () => expect(1 + 1).toBe(2))"])).toBeUndefined()
  })

  test('the serial override names its reason', () => {
    expect(serialReason({ ...base, serial: 'binds a port' }, [])).toBe('serial: binds a port')
  })

  test('a watch session and a git repository run alone', () => {
    const watch = { argv: [], tty: true, steps: [], capture: [] }
    expect(serialReason({ ...base, watch } as unknown as FixtureManifest, [])).toBe('watch session')
    expect(serialReason({ ...base, scm: { steps: [] } } as unknown as FixtureManifest, [])).toBe(
      'git repository',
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
  ])('a file with %s runs alone', (text) => {
    expect(serialReason(base, ['// header', text])).toBe('timing API')
  })

  test('a timeout in the manifest runs alone', () => {
    const manifest = {
      ...base,
      config: { vitest: { test: { testTimeout: 20 } } },
    } as FixtureManifest
    expect(serialReason(manifest, [])).toBe('timing API')
  })
})
