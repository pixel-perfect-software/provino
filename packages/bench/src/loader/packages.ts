// Generated packages for the loader benches: one way to put a package into a project's
// `node_modules`.
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Writes `files` (path relative to `root` -> text) under `root`. */
export async function writeTree(root: string, files: ReadonlyMap<string, string>): Promise<void> {
  const dirs = new Set<string>()
  for (const path of files.keys()) dirs.add(dirname(join(root, path)))
  for (const dir of dirs) mkdirSync(dir, { recursive: true })
  await Promise.all([...files].map(([path, text]) => writeFile(join(root, path), text)))
}

/** Links the bench's own installed package `name` into `<root>/node_modules`. */
export function linkPackage(root: string, name: string): void {
  const bench = realpathSync(fileURLToPath(new URL('../..', import.meta.url)))
  mkdirSync(join(root, 'node_modules'), { recursive: true })
  symlinkSync(
    realpathSync(join(bench, 'node_modules', name)),
    join(root, 'node_modules', name),
    'dir',
  )
}

/**
 * Writes the package `name` into `<root>/node_modules/<name>`: a `package.json` (with `main` when
 * one is given) and `files`, keyed by their path inside the package.
 */
export function writePackage(
  root: string,
  name: string,
  files: Iterable<readonly [string, string]>,
  main?: string,
): void {
  const dir = join(root, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  const manifest = main === undefined ? { name } : { name, main }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest)}\n`)
  const made = new Set<string>([dir])
  for (const [path, text] of files) {
    const file = join(dir, path)
    const parent = dirname(file)
    if (!made.has(parent)) {
      mkdirSync(parent, { recursive: true })
      made.add(parent)
    }
    writeFileSync(file, text)
  }
}
