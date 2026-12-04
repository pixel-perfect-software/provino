# @provino/timers

The fake clock, over `@sinonjs/fake-timers`, and the timer members of a dialect's `jest` object built on it. A dialect's timers policy supplies every value, and a dialect may supply legacy fake timers the clock hands over to when a test asks for them (the Jest dialect does).

This package is a building block of [Provino](https://github.com/pixel-perfect-software/provino), a test runner for Jest projects, on npm as [`provino`](https://www.npmjs.com/package/provino). The `provino` package ships every `@provino/*` package inlined in one bundle, so you install `provino`, not this package.

**Versioning:** this package is `@beta` as a whole. There is no semver promise for it before 1.0, and its API can change in any release.

[MIT](https://github.com/pixel-perfect-software/provino/blob/main/LICENSE)
