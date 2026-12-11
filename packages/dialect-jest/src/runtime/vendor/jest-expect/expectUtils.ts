// provino: Provino's own file (D289). The matchers' equality is the copy of @jest/expect-utils that
// @provino/expect vendors, not the installed package: the installed one decides `instanceof Error`
// (and Date, Set, Map) in its own realm, and at the `realm` tier a test file's values are made of the
// file's, so two of its Errors never compared as Jest compares them. The vendored copy asks the file's
// realm too (`@provino/expect`'s `realm` option) and is held equal to the real package by its own
// `equals.test.ts`.
export {
  arrayBufferEquality,
  equals,
  getObjectKeys,
  getObjectSubset,
  getPath,
  isA,
  isError,
  iterableEquality,
  pathAsArray,
  sparseArrayEquality,
  subsetEquality,
  typeEquality,
} from '@provino/expect'
