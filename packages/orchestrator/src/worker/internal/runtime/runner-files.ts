// Which files are Provino's own, for `ModulePolicy.stackRunnerFrames: 'hide'`: the frames a
// project's stack walk should not meet below its own code, as it never meets Jest's (they sit under
// `node_modules/jest*`, which such a walk drops). Three layouts:
//
// - an install: `node_modules/provino` and `node_modules/@provino/<name>` (the umbrella's bundle
//   and the add-ons), wherever the package manager put them (pnpm's store path and Yarn PnP's
//   cache and unplugged paths end the same way);
// - this checkout, run from source or from its own builds: `<checkout>/packages/<name>/src` or
//   `/dist`, where `<checkout>` is read off this module's own path. A test, fixture or project
//   under `packages/` sits in neither directory, and the loader never hides a module it compiled;
// - any other copy (a `link:` or `file:` install, a vendored build): the real directory of the
//   package this module is in (the nearest `package.json` above it), so a linked umbrella's frames
//   go. Limit: an add-on linked from outside `node_modules` is not found this way (the worker can't
//   name the dialects), so its frames stay.
//
// The same install pattern has two more copies, which share no module with this one: the
// coordinator's `open-handles.ts` (`isOwnFile`) and the Jest dialect's `failure-message.ts`
// (`isProvinoFrame`).
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** An installed Provino package on a decoded path. */
const INSTALLED = /[\\/]node_modules[\\/](?:provino|@provino[\\/][^\\/]+)[\\/]/

/** A checkout's package source or build; the first group is its `packages` directory. */
const CHECKOUT_FILE = /^(.*[\\/]packages[\\/])[^\\/]+[\\/](?:src|dist)[\\/]/

/**
 * The checkout's `packages` directory (with its trailing separator) when `self`, a module's own
 * path, is one of its packages' `src` or `dist` files, else `null` (an install).
 * @internal
 */
export function checkoutPackagesOf(self: string): string | null {
  if (self.includes(`${sep}node_modules${sep}`)) return null
  return CHECKOUT_FILE.exec(self)?.[1] ?? null
}

/**
 * The real directory of the package `self` (a module's own path) is in, with its trailing
 * separator: the nearest directory above it with a `package.json`. `null` when there is none.
 * @internal
 */
export function packageRootOf(self: string): string | null {
  for (let dir = dirname(self); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'package.json'))) {
      try {
        return realpathSync(dir) + sep
      } catch {
        return dir + sep
      }
    }
    if (dirname(dir) === dir) return null
  }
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
 * Provino package's, a package source or build of the checkout `packages` names (from
 * `checkoutPackagesOf`; `null` for none), or a file under `root` (from `packageRootOf`; `null`
 * for none).
 * @internal
 */
export function runnerFileIn(
  packages: string | null,
  root: string | null = null,
): (file: string) => boolean {
  return (file) => {
    const path = pathOf(file)
    if (INSTALLED.test(path)) return true
    if (root !== null && path.startsWith(root)) return true
    return packages !== null && CHECKOUT_FILE.exec(path)?.[1] === packages
  }
}

/**
 * `runnerFileIn` for the copy of Provino `self` (a module's own path) is in: a checkout's
 * packages, else the real directory of its package.
 * @internal
 */
export function runnerFileFor(self: string): (file: string) => boolean {
  const packages = checkoutPackagesOf(self)
  return runnerFileIn(packages, packages === null ? packageRootOf(self) : null)
}

let ownFiles: ((file: string) => boolean) | undefined

/**
 * Whether a stack frame's file is one of Provino's own, for the copy of Provino this module is in.
 * The layout is read on the first call, so a worker whose policy keeps every frame reads none.
 * @internal
 */
export function isRunnerFile(file: string): boolean {
  ownFiles ??= runnerFileFor(fileURLToPath(import.meta.url))
  return ownFiles(file)
}
