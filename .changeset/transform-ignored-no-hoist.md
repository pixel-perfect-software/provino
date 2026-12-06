---
'provino': patch
---

Under `provino jest`, a project file that `transformIgnorePatterns` match (`["<rootDir>"]`, with or without a `transform` of the project's own) is no longer given `jest.mock` hoisting or the factory's out-of-scope check, as Jest runs no transform on it. A factory that reads a variable declared above it now works there, and a `require` written above the call gets the real module, where before the file failed with "The module factory of `jest.mock()` is not allowed to reference any out-of-scope variables".
