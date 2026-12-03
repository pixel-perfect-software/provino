// `@provino/dialect-jest/internal/dialect`: the dialect's values, which `provino` reads to run a Jest
// project, and which the bench and the harness compare against. A protocol between `provino` and
// this add-on of the same version (D234): no semver promise, so no API report. The type import
// keeps `'jest'` a `DialectName` in a program that imports only this entry: the registration is
// `options.ts`'s, which the root entry holds.
import type {} from '../options.ts'

export { jestDialect, jestPolicy } from '../dialect.ts'
export { jestExpectPolicy } from '../expect-policy.ts'
export { jestHoistPolicy } from '../hoist-policy.ts'
export { jestMockPolicy } from '../mock-policy.ts'
