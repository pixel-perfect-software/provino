import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type PackageManifest, readManifest } from './package-json.ts'

/** The repository root: two levels above `tooling/packaging/src`. */
export const ROOT: string = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** A workspace package: where it is and what its package.json says. */
export interface WorkspacePackage {
  /** Absolute directory. */
  readonly dir: string
  /** Repo-relative directory with `/`: `packages/core`. */
  readonly rel: string
  readonly manifest: PackageManifest
}

/**
 * Every package under `packages/` and `tooling/` (the roots of `pnpm-workspace.yaml`), sorted by
 * directory, and the root package.json as `.`.
 * @internal
 */
export function readWorkspacePackages(root: string = ROOT): readonly WorkspacePackage[] {
  const found: WorkspacePackage[] = [{ dir: root, rel: '.', manifest: readManifest(root) }]
  for (const base of ['packages', 'tooling']) {
    for (const entry of readdirSync(join(root, base), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = join(root, base, entry.name)
      try {
        found.push({ dir, rel: `${base}/${entry.name}`, manifest: readManifest(dir) })
      } catch {
        // A directory with no package.json (a scratch directory) isn't a package.
      }
    }
  }
  return found.sort((a, b) => a.rel.localeCompare(b.rel))
}

/**
 * Whether a package is published: not `private`, and not the root.
 * @internal
 */
export function isPublished(pkg: WorkspacePackage): boolean {
  return pkg.rel !== '.' && !pkg.manifest.private
}

/**
 * The packages that are published.
 * @internal
 */
export function publicPackages(root: string = ROOT): readonly WorkspacePackage[] {
  return readWorkspacePackages(root).filter(isPublished)
}

/**
 * The packages semver is promised for (D67, narrowed by D234 for 1.0): `provino` (its public
 * subpaths) and `@provino/dialect-jest` (its root entry; its `internal/*` subpaths are a protocol
 * between same-version builds and get no report). Their API reports are committed and a change to
 * a `@public` signature needs a changeset. Every other published package (`@provino/types`, the
 * environments, the experimental `@provino/dialect-vitest` among them) is `@beta` as a whole: its
 * `@public` tags say a symbol is exported on purpose, and promise nothing, so it has no report. The
 * user-facing types are re-exported from `provino/*`.
 * @internal
 */
export const SEMVER_PACKAGES: readonly string[] = ['provino', '@provino/dialect-jest']
