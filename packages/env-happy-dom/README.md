# @provino/env-happy-dom

Provino's own happy-dom test environment: a fresh `GlobalWindow` for each test file, put on the worker's global and removed exactly afterwards. `happy-dom` (`>=21 <22`) is an optional peer dependency. This environment serves projects that use Provino's own config (`environment: 'happy-dom'`); jsdom stays the default DOM.

This package is a building block of [Provino](https://github.com/pixel-perfect-software/provino), a test runner for Jest projects, on npm as [`provino`](https://www.npmjs.com/package/provino). The `provino` package ships every `@provino/*` package inlined in one bundle, so you install `provino`, not this package.

**Versioning:** this package is `@beta` as a whole. There is no semver promise for it before 1.0, and its API can change in any release. What a user needs from it is re-exported from `provino`'s own entries (`provino/config`, `provino/environment`, `provino/reporters`), which are held to semver.

[MIT](https://github.com/pixel-perfect-software/provino/blob/main/LICENSE)
