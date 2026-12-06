---
'provino': patch
---

Under `provino jest`, a project file no transform takes is no longer given `jest.mock` hoisting or the factory's out-of-scope check, as Jest runs no transform on it: one that `transformIgnorePatterns` match (`["<rootDir>"]`, with or without a `transform` of the project's own), one no `transform` pattern matches (a `.js` test under a transform for `.ts` files, a `.cjs` test under Jest's default), and every file under `transform: {}`. A factory that reads a variable declared above it now works there, and a `require` written above the call gets the real module, where before the file failed with "The module factory of `jest.mock()` is not allowed to reference any out-of-scope variables".
