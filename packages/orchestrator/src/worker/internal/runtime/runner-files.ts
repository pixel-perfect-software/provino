// Which files are Provino's own, for `ModulePolicy.stackRunnerFrames: 'hide'`: the frames a
// project's stack walk should not meet below its own code, as it never meets Jest's (they sit under
// `node_modules/jest*`, which such a walk drops). Two layouts:
//
// - an install: `node_modules/provino` and `node_modules/@provino/<name>` (the umbrella's bundle
//   and the add-ons), wherever the package manager put them (pnpm's store path ends the same way);
// - this checkout, run from source or from its own builds: `<checkout>/packages/<name>/src` or
//   `/dist`, where `<checkout>` is read off this module's own path. A test, fixture or project
//   under `packages/` sits in neither directory, and the loader never hides a module it compiled.
//
// The orchestrator's coordinator has its own copy of the install rule (`open-handles.ts`): the two
// halves share no module.
import { sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** An installed Provino package on a decoded path. */
const INSTALLED = /[\\/]node_modules[\\/](?:provino|@provino[\\/][^\\/]+)[\\/]/

/** A package's `src` or `dist` under a checkout's `packages` directory, on the rest of a path. */
const CHECKOUT_PACKAGE = /^[^\\/]+[\\/](?:src|dist)[\\/]/

/**
 * The checkout's `packages` directory (with its trailing separator) when `self`, a module's own
 * path, is one of its packages' `src` or `dist` files, else `null` (an install).
 * @internal
 */
export function checkoutPackagesOf(self: string): string | null {
  if (INSTALLED.test(self) || self.includes(`${sep}node_modules${sep}`)) return null
  const marker = `${sep}packages${sep}`
  for (let at = self.lastIndexOf(marker); at !== -1; at = self.lastIndexOf(marker, at - 1)) {
    const packages = self.slice(0, at + marker.length)
    if (CHECKOUT_PACKAGE.test(self.slice(packages.length))) return packages
    if (at === 0) break
  }
  return null
}

/** A stack frame's file name as a path: V8 names an ES module Node loaded by its `file:` URL. */
function pathOf(file: string): string {
  if (!file.startsWith('file:')) return file
  try {
    return fileURLToPath(file)
  } catch {
    return file
  }
}

/**
 * Whether a stack frame's file (a path or a `file:` URL) is one of Provino's own: an installed
 * Provino package's, or a package source or build of the checkout `packages` names (from
 * `checkoutPackagesOf`; `null` for none).
 * @internal
 */
export function runnerFileIn(packages: string | null): (file: string) => boolean {
  return (file) => {
    const path = pathOf(file)
    if (INSTALLED.test(path)) return true
    return (
      packages !== null &&
      path.startsWith(packages) &&
      CHECKOUT_PACKAGE.test(path.slice(packages.length))
    )
  }
}

/**
 * Whether a stack frame's file is one of Provino's own, for the copy of Provino this module is in.
 * @internal
 */
export const isRunnerFile: (file: string) => boolean = runnerFileIn(
  checkoutPackagesOf(fileURLToPath(import.meta.url)),
)
