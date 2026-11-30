// The version of a package this one depends on, for a cache key or a fingerprint. Shared in shape with `@provino/transform`'s copy (neither may import the other's internals).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * The `version` in a dependency's `package.json`, whose URL `resolveManifest` gives (the caller's
 * own `import.meta.resolve('<name>/package.json')`, a literal, so the lookup is the caller's
 * dependency and the build can read it), or `'unknown'` when the package does not export its
 * `package.json` or the file has no version.
 *
 * `import.meta.resolve` runs every resolve hook in the thread, so it finds a package wherever Node's
 * own import would: under Yarn's Plug'n'Play, whose loader resolves packages that no
 * `node_modules` directory holds, and reads them inside its zip archives. `module.findPackageJSON`
 * with a bare name runs Node's built-in resolution alone, so it threw ERR_MODULE_NOT_FOUND there.
 * @internal
 */
export function packageVersionOf(resolveManifest: () => string): string {
  let url: string
  try {
    url = resolveManifest()
  } catch (error) {
    if ((error as { readonly code?: unknown } | null)?.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
      return 'unknown'
    }
    throw error
  }
  const pkg: { readonly version?: unknown } = JSON.parse(readFileSync(fileURLToPath(url), 'utf8'))
  return typeof pkg.version === 'string' ? pkg.version : 'unknown'
}
