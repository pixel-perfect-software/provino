# @provino/env-node

The Node test environment: test code sees the worker's own global, and after each file the environment puts the global back exactly as it was, down to property descriptors.

This package is a building block of [Provino](https://github.com/pixel-perfect-software/provino), a test runner for Jest projects, on npm as [`provino`](https://www.npmjs.com/package/provino). The `provino` package ships every `@provino/*` package inlined in one bundle, so you install `provino`, not this package.

**Versioning:** this package has no API promise of its own: it ships at `provino`'s version, and what a user needs from it is re-exported from `provino`'s own entries (`provino/config`, `provino/environment`, `provino/reporters`), which are held to semver.

[MIT](https://github.com/pixel-perfect-software/provino/blob/main/LICENSE)
