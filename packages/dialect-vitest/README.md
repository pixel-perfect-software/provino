# @provino/dialect-vitest

Provino's Vitest 5.0 dialect: Vitest's policy values, its hoisting rules, and the `.each` title formatting and pretty-format code copied from Vitest. It is not wired into a run yet: `provino vitest` is not available, and the Vitest config reader, flags and `vi` object are not built.

This package is [Provino](https://github.com/pixel-perfect-software/provino)'s Vitest add-on: install it beside [`provino`](https://www.npmjs.com/package/provino), which it names as a peer and whose engine it runs on, for `provino vitest`. It carries Chai, which Vitest's matchers use, so a project without it installs none.

**Experimental.** This package has no API promise: anything in it may change in any release until the Vitest dialect lands, after 1.0. It ships at `provino`'s version, so an install of it must match the `provino` beside it.

[MIT](https://github.com/pixel-perfect-software/provino/blob/main/LICENSE)
