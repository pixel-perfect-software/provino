// The worker's number in the variable the policy names, and putting back what was there.
import process from 'node:process'
import { afterEach, describe, expect, it } from 'provino'
import { setWorkerNumber } from './worker-number.ts'

const NAME = 'PROVINO_TEST_WORKER_NUMBER'

describe('setWorkerNumber', () => {
  afterEach(() => {
    delete process.env[NAME]
  })

  it('writes the number as a string and removes the variable when it was absent', () => {
    delete process.env[NAME]
    const restore = setWorkerNumber(NAME, 3)
    expect(process.env[NAME]).toBe('3')
    restore()
    expect(Object.keys(process.env)).not.toContain(NAME)
  })

  it('puts back the value the variable held, an empty string included', () => {
    process.env[NAME] = ''
    const restore = setWorkerNumber(NAME, 2)
    expect(process.env[NAME]).toBe('2')
    restore()
    expect(process.env[NAME]).toBe('')
  })
})
