// The loader's own message codes, read from `ModulePolicy.messages` like the module-mock
// registry's (B13c Gap 4): a dialect's text overrides the neutral one, and a code with no neutral
// text does nothing unless the dialect gives one. Neutral code never asks which runner it is.
import type { ModulePolicy } from '@provino/types'

/**
 * - `transform-failed`: a file's transform reported an error. `{file}` is its path, `{where}` the
 *   `:line:column` of the error (empty when it has none), `{message}` the error's text. A code
 *   frame, when there is one, follows after a blank line.
 * - `transformer-failed`: a hosted transformer threw. `{message}` is the thrown error's own text
 *   (a thrown string is the string), `{file}` its path. The error keeps the thrown class as its
 *   `name`, so it prints as the transformer's `Name: message` (a thrown string has no class).
 * - `module-not-found`: an import or `require` whose specifier doesn't resolve, and that no mock
 *   stands in for. `{specifier}` as written, `{importer}` the importing file, `{from}` that file
 *   relative to the loader's root (`/` separators).
 * - `unresolved-mock-import`: loading a test file failed on a mock that can't stand in for a
 *   relative path (`unresolved-relative-mock`). `{message}` is that error's text, `{importer}` the
 *   test file. No neutral text: the error is as thrown unless the dialect gives one.
 * - `resolve-paths-not-found`: `require.resolve(specifier, { paths })` found the specifier from
 *   none of the paths, under `requireResolvePaths: 'importer-relative'`. `{specifier}` as written,
 *   `{paths}` the paths as given, joined by `', '` inside one pair of single quotes (an empty list is one empty entry), `{importer}` the requiring
 *   file. No neutral text: the miss is then a `module-not-found`.
 * - `resolve-paths-name-missing`, `resolve-paths-name-empty`: `require.resolve.paths` was given no name
 *   (`null` or `undefined`) or an empty one, under `requireResolvePaths: 'importer-relative'`. No
 *   placeholders. No neutral text: Node's own `require.resolve.paths` then answers.
 * - `module-hooks-unsupported`: `register` or `registerHooks` called on the `module` class of
 *   `moduleBuiltin: 'registry'`. `{name}` is the function's name. No neutral text: Node's own stays.
 * - `require-esm`: Node could not load a `node_modules` file with ES module syntax that no
 *   transform takes (its native load threw). `{path}` is the file. No neutral text: Node's own
 *   error stands unless the dialect gives one.
 */
export type LoaderMessageCode =
  | 'transform-failed'
  | 'transformer-failed'
  | 'module-not-found'
  | 'unresolved-mock-import'
  | 'require-esm'
  | 'resolve-paths-not-found'
  | 'resolve-paths-name-missing'
  | 'resolve-paths-name-empty'
  | 'module-hooks-unsupported'

const NEUTRAL: Readonly<Partial<Record<LoaderMessageCode, string>>> = {
  'transform-failed': '{file}{where}: {message}',
  'transformer-failed': '{message}',
  'module-not-found': "Cannot find module '{specifier}' imported from {importer}",
}

/** The text for `code`, filled with `values`, or `undefined` when neither the policy nor the neutral set has one. */
export function loaderMessage(
  policy: ModulePolicy,
  code: LoaderMessageCode,
  values: Readonly<Record<string, string>>,
): string | undefined {
  const template = policy.messages[code] ?? NEUTRAL[code]
  if (template === undefined) return undefined
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    Object.hasOwn(values, key) ? (values[key] ?? '') : whole,
  )
}
