// `require.resolve.paths(name)` under `ModulePolicy.requireResolvePaths: 'importer-relative'`:
// jest-runtime 30.5.2's `resolvePaths` (`internals/cjsRequire.ts` L169-L194) over jest-resolve's
// `getModulePaths` (`nodeModulesPaths.ts`), recorded by `resolve/require-resolve-paths`.
import { realpathSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { isAbsolute, join, parse, resolve } from 'node:path'

/**
 * The lookup list for `name` from the file `importer`: `null` for a builtin no name-mapper rule takes
 * (`mapped`; jest-runtime's `isCoreModule`, `isBuiltin(name) && !_isAliasModule(name)`, so a
 * `node:` name Node has no module for is looked up like any other), the
 * importer's directory alone for a name that starts with `.`, else every directory from the
 * importer's real directory up to the root, each joined with every one of `moduleDirectories` in
 * turn (an absolute one only once, for the importer's directory as written). Jest appends its global
 * paths, which its build finds none of (the recording ends with the root's), so none follow. The
 * caller words a missing or empty `name`.
 */
export function importerLookupPaths(
  importer: string,
  name: string,
  moduleDirectories: readonly string[],
  mapped: (name: string) => boolean = () => false,
): string[] | null {
  const fromDir = resolve(importer, '..')
  if (name.startsWith('.')) return [fromDir]
  if (isBuiltin(name) && !mapped(name)) return null
  let physical: string
  try {
    physical = realpathSync.native(fromDir)
  } catch {
    physical = fromDir
  }
  const prefix = /^[A-Za-z]:/.test(fromDir) ? '' : /^\\\\/.test(fromDir) ? '\\\\' : '/'
  const above = [physical]
  let parsed = parse(physical)
  while (parsed.dir !== above.at(-1)) {
    above.push(parsed.dir)
    parsed = parse(parsed.dir)
  }
  const paths: string[] = []
  for (const dir of above) {
    for (const moduleDir of moduleDirectories) {
      if (isAbsolute(moduleDir)) {
        if (dir === fromDir && moduleDir !== '') paths.push(moduleDir)
      } else {
        paths.push(join(prefix, dir, moduleDir))
      }
    }
  }
  return paths
}
