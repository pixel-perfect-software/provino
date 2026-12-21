---
'provino': patch
'@provino/dialect-jest': patch
---

`provino jest` serves a file under any `__mocks__` directory below the project's roots as the manual mock of its path under `__mocks__`, as Jest's haste map does: a bare `require` of that name gets it with no `jest.mock` call (a subpath of a package that is not installed, a name an installed package has, a name beside a user module, a directory's `index`), `jest.unmock` gives the real module, and two files with one mock name print Jest's duplicate-mock warning. Before, only `<rootDir>/__mocks__` was looked at. As in Jest, a `__mocks__` file applies with no mock call only to a module run as CommonJS (an ES module's `import` gets the real package), and a manual mock that requires its own name gets the real package rather than itself.
