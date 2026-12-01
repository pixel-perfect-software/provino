---
"provino": patch
---

Under `isolation: 'none'`, a test file that calls `mock` or `unmock` now runs at `registry` on its own, so its mocks no longer miss modules an earlier file loaded or leak mocked modules into later files; files without mocks still share the worker's module graph. Provino parses the files that may hold a call, so `spy.mock.calls`, an import path like `./mocks/server.ts` or a comment no longer counts, and a setup file that calls `mock` runs every file of its project at `registry`. The run prints one line counting the files it raised. A mock call Provino can't see before the run (a computed member name, or a Jest-dialect `jest.doMock`) fails the file (`API_MOCK_ISOLATION_NONE`, `LOADER_MOCK_ISOLATION_NONE`), naming the file and suggesting `isolation: 'registry'` or a `@provino-isolate registry` docblock.
