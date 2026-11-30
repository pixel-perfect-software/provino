---
"provino": patch
---

Under `isolation: 'none'`, a test file that calls `mock` or `unmock` now runs at `registry` on its own, so its mocks no longer miss modules an earlier file loaded or leak mocked modules into later files; files without mocks still share the worker's module graph. A mock call Provino can't see before the run (a computed member name) fails the file with `API_MOCK_ISOLATION_NONE`, naming the file and suggesting `isolation: 'registry'` or a `@provino-isolate registry` docblock.
