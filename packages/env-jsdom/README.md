# @provino/env-jsdom

Provino's own jsdom test environment: a fresh window for each test file, put on the worker's global and removed exactly afterwards. `jsdom` (`>=26 <32`) is an optional peer dependency; jsdom 31 itself needs Node 22.22.2, 24.15 or later. This environment serves projects that use Provino's own config; a Jest project's `testEnvironment: 'jsdom'` runs the project's own `jest-environment-jsdom` instead.

This package is a building block of [Provino](https://github.com/pixel-perfect-software/provino), a test runner for Jest projects, on npm as [`provino`](https://www.npmjs.com/package/provino). The `provino` package ships every `@provino/*` package inlined in one bundle, so you install `provino`, not this package.

**Versioning:** this package is `@beta` as a whole. There is no semver promise for it before 1.0, and its API can change in any release. What a user needs from it is re-exported from `provino`'s own entries (`provino/config`, `provino/environment`, `provino/reporters`), which are held to semver.

[MIT](https://github.com/pixel-perfect-software/provino/blob/main/LICENSE)
