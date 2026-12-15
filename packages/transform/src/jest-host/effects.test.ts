import { afterEach, expect, test } from 'provino'
import { applyEnvDelta, envDeltaSince, snapshotEnv, watchFormatter } from './effects.ts'

const NAMES = ['PROVINO_EFFECT_A', 'PROVINO_EFFECT_B', 'PROVINO_EFFECT_C']
const formatter = Error.prepareStackTrace
afterEach(() => {
  for (const name of NAMES) delete process.env[name]
  Error.prepareStackTrace = formatter
})

test('the delta holds a variable set, one changed and one deleted, and nothing else', () => {
  process.env.PROVINO_EFFECT_B = 'before'
  process.env.PROVINO_EFFECT_C = 'gone'
  const snapshot = snapshotEnv()
  process.env.PROVINO_EFFECT_A = 'new'
  process.env.PROVINO_EFFECT_B = 'after'
  delete process.env.PROVINO_EFFECT_C
  expect(envDeltaSince(snapshot)).toEqual({
    PROVINO_EFFECT_A: 'new',
    PROVINO_EFFECT_B: 'after',
    PROVINO_EFFECT_C: null,
  })
  expect(envDeltaSince(snapshotEnv())).toEqual({})
})

test('a delta replays: set and changed variables take the value, a deleted one goes', () => {
  process.env.PROVINO_EFFECT_C = 'gone'
  applyEnvDelta({ PROVINO_EFFECT_A: 'x', PROVINO_EFFECT_C: null })
  expect(process.env.PROVINO_EFFECT_A).toBe('x')
  expect(process.env.PROVINO_EFFECT_C).toBeUndefined()
})

test('watchFormatter reports a write of Error.prepareStackTrace, and not a rewrite of the same value', () => {
  const unchanged = watchFormatter()
  Error.prepareStackTrace = formatter
  expect(unchanged()).toBe(false)
  const changed = watchFormatter()
  Error.prepareStackTrace = (error, frames) => `${String(error)}${frames.length}`
  expect(changed()).toBe(true)
})
