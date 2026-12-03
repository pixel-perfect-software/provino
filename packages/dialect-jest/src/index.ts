// @provino/dialect-jest: the Jest 30.5 dialect, an add-on of `provino` (D187). The root entry is
// what a user writes: `JestDialectOptions` and the registration that makes `dialect: 'jest'` type-check
// (`import type {} from '@provino/dialect-jest'` in a config). The dialect's values (`jestDialect`
// and its policy) are `./internal/dialect`'s: `provino` reads them, and they carry no semver (D234).
export type { JestDialectOptions } from './options.ts'
