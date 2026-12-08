---
"@provino/dialect-jest": patch
"@provino/types": patch
"@provino/mock": patch
"@provino/policy": patch
"provino": patch
---

`provino jest`: a `jest.mock`, `jest.doMock` or `jest.unmock` of a bare name that has a `__mocks__` file now reaches every importer of that name, including a package whose own `require` resolves to another installed copy, as Jest keys such a call by the mock name and not by the file the caller resolves to. A name with no `__mocks__` file stays keyed by file. The new `module.rootMockKey` policy key keeps native and Vitest projects keyed by file.
