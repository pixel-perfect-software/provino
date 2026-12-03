/**
 * Types for the globals the Jest dialect injects into a test file: `describe`, `it`, `test`,
 * the hooks and `expect`. Import it for its types only (`import 'provino/globals'`, or list it
 * in `compilerOptions.types`); it has no effect at run time.
 *
 * @remarks
 * A project with no dialect and `globals: true` uses `provino/globals/native` instead. The two
 * cannot be used in one program.
 *
 * @packageDocumentation
 */
// `provino/globals`: ambient declarations for the globals the Jest dialect injects into a test
// file (`describe`, `it`, `test`, the hooks and `expect`), typed with `provino`'s own types: `it`
// and `test` are `TestApi` (a Jest project's have no `extend`). Import it for its types only, for a
// project that wants the globals typed without `@types/jest`: `import 'provino/globals'`, or list it
// in `compilerOptions.types`. The import has no effect at run time. A project with no dialect and
// `globals: true` uses `provino/globals/native`.
import type { ProvinoApi, ProvinoExpect, SuiteApi, TestApi } from './index.ts'

declare global {
  // `var`, not `const`: only a `var` declares a property of `globalThis`.
  var describe: SuiteApi
  var it: TestApi
  var test: TestApi
  var beforeAll: ProvinoApi['beforeAll']
  var afterAll: ProvinoApi['afterAll']
  var beforeEach: ProvinoApi['beforeEach']
  var afterEach: ProvinoApi['afterEach']
  var expect: ProvinoExpect
}
