// The version of a package this one depends on, for a cache key or a fingerprint. The same helper
// lives in `@provino/transform` (neither package may import the other's internals).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

type Manifest = { readonly name?: unknown; readonly version?: unknown }

const versionOf = (pkg: Manifest): string =>
  typeof pkg.version === 'string' ? pkg.version : 'unknown'

/** The `version` of the `package.json` at `path`, or `'unknown'` when it has none. */
export function versionAt(path: string): string {
  const pkg: Manifest = JSON.parse(readFileSync(path, 'utf8'))
  return versionOf(pkg)
}

/**
 * The version in the `package.json` of the package `name` whose main entry is the file at `url`,
 * found by walking up.
 */
function versionAboveEntry(name: string, url: string): string {
  for (let dir = dirname(fileURLToPath(url)); ; dir = dirname(dir)) {
    try {
      const pkg: Manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      if (pkg.name === name) return versionOf(pkg)
    } catch (error) {
      if ((error as { readonly code?: unknown } | null)?.code !== 'ENOENT') throw error
    }
    if (dirname(dir) === dir) {
      throw new Error(`Provino could not find the package.json of "${name}" above its entry ${url}`)
    }
  }
}

/**
 * The `version` of the dependency `name`, read as the caller's own import of it would find it:
 * `resolve.manifest` and `resolve.main` are the caller's `import.meta.resolve` of `'<name>/package.json'`
 * and of `'<name>'`, each with the specifier written out (the build reads those literals).
 *
 * `import.meta.resolve` runs every resolve hook in the thread, so it finds a package wherever Node's
 * own import would: under Yarn's Plug'n'Play, whose loader resolves packages that no
 * `node_modules` directory holds, and reads them inside its zip archives. `module.findPackageJSON`
 * with a bare name runs Node's built-in resolution alone, so it threw ERR_MODULE_NOT_FOUND there.
 * It also obeys `exports`: a package that does not export `./package.json` is found through its
 * main entry instead, walking up to the `package.json` that names it, so a release that drops
 * that export keeps its version in the cache key. `'unknown'` is only a manifest with no version.
 * @internal
 */
export function dependencyVersionOf(
  name: string,
  resolve: { readonly manifest: () => string; readonly main: () => string },
): string {
  let url: string
  try {
    url = resolve.manifest()
  } catch (error) {
    if ((error as { readonly code?: unknown } | null)?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
      throw error
    }
    return versionAboveEntry(name, resolve.main())
  }
  return versionAt(fileURLToPath(url))
}
