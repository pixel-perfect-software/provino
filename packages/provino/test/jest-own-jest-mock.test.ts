// `provino jest` serves `@jest/globals`, `expect` and `@jest/expect` but not `jest-mock`: a
// test file's require or import of it loads the project's own package, and with none installed it
// fails with the module-not-found error, as in Jest 30.5.2 (`module/own-jest-mock`,
// `module/no-jest-mock`).
import { describe, it } from 'provino'
import { holdsJestStatuses } from './live-jest.ts'

describe('jest-mock is not served, against Jest 30.5.2', () => {
  it("module/own-jest-mock: a require and an import get the project's package", () =>
    holdsJestStatuses('module/own-jest-mock'))

  it("module/no-jest-mock: with none installed a require throws Jest's not-found error", () =>
    holdsJestStatuses('module/no-jest-mock'))
})
