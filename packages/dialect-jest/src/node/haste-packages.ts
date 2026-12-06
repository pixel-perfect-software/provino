// Jest's haste packages (jest-haste-map 30.5): every `package.json` with a `name` under the
// project's `roots`, outside `node_modules`, is registered by that name (`worker.ts` L49-L62), and
// jest-resolve falls back to `<that package's directory>/<rest>` when normal resolution misses
// `name/rest` (`resolver.ts` L294-L305, `_getHasteModulePath` L509-L516). The crawl follows
// `createHasteMap` (jest-runtime `index.ts` L329-L368): files with an extension in
// `moduleFileExtensions`, so only when `json` is one; `modulePathIgnorePatterns` (and a
// `cacheDirectory` inside `rootDir`) joined into one pattern over the absolute path; every path
// containing `/node_modules/` left out, whatever `haste.retainAllFiles` says (a retained file is
// never processed: `index.ts` `_processFile`); symlinks followed only under
// `haste.enableSymlinks`. A name two files share is a collision (`lib/FileProcessor.ts`
// L91-L127): Jest warns once, with this text, and the name has no package.
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import type { Diagnostic } from '@provino/types'
import type { JestProjectConfig } from './types.ts'

const NODE_MODULES = `${sep}node_modules${sep}`
const PACKAGE_JSON = `${sep}package.json`

/** What the crawl found: each name registered once, to its directory, and a warning per collision. */
export interface HastePackages {
  readonly packages: Readonly<Record<string, string>>
  readonly diagnostics: readonly Diagnostic[]
}

/** The ignore pattern `createHasteMap` builds, or `null` for none. */
function ignorePatternOf(project: JestProjectConfig): RegExp | null {
  const parts = [...project.modulePathIgnorePatterns]
  if (project.cacheDirectory.startsWith(project.rootDir + sep)) parts.push(project.cacheDirectory)
  if (parts.length === 0) return null
  try {
    return new RegExp(parts.join('|'))
  } catch {
    // Jest's normalize has already refused a pattern that is no regular expression.
    return null
  }
}

/** Every `package.json` under `root` the haste map would read, in a stable order. */
function crawl(
  root: string,
  ignore: RegExp | null,
  followSymlinks: boolean,
  seen: Set<string>,
  found: string[],
): void {
  // A directory is reached twice only through a symlink, so only then is its real path asked.
  if (followSymlinks) {
    let real: string
    try {
      real = realpathSync(root)
    } catch {
      return
    }
    if (seen.has(real)) return
    seen.add(real)
  }
  let entries: Dirent[]
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    const path = join(root, entry.name)
    let isDirectory = entry.isDirectory()
    let isFile = entry.isFile()
    if (entry.isSymbolicLink()) {
      if (!followSymlinks) continue
      try {
        const stats = statSync(path)
        isDirectory = stats.isDirectory()
        isFile = stats.isFile()
      } catch {
        continue
      }
    }
    if (isDirectory) {
      if (entry.name === 'node_modules') continue
      crawl(path, ignore, followSymlinks, seen, found)
    } else if (isFile && entry.name === 'package.json') {
      if (path.includes(NODE_MODULES) || !path.endsWith(PACKAGE_JSON)) continue
      if (ignore?.test(path) === true) continue
      found.push(path)
    }
  }
}

/** The name a `package.json` registers, or `undefined` for none (no name, or not JSON). */
function nameOf(path: string): string | undefined {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof data !== 'object' || data === null || !('name' in data)) return undefined
    const { name } = data
    return typeof name === 'string' && name !== '' ? name : undefined
  } catch {
    // Jest's haste map fails the run on a package.json that is not JSON; Provino leaves it out.
    return undefined
  }
}

/**
 * The haste packages of one project: name to directory, and the collision warnings Jest prints.
 * Empty when `moduleFileExtensions` has no `json`.
 */
export function hastePackages(project: JestProjectConfig): HastePackages {
  if (!project.moduleFileExtensions.includes('json')) return { packages: {}, diagnostics: [] }
  const ignore = ignorePatternOf(project)
  const followSymlinks = project.haste.enableSymlinks === true
  const files: string[] = []
  const seen = new Set<string>()
  for (const root of project.roots) crawl(root, ignore, followSymlinks, seen, files)
  const byName = new Map<string, string>()
  const collided = new Set<string>()
  const diagnostics: Diagnostic[] = []
  for (const file of files) {
    const name = nameOf(file)
    if (name === undefined) continue
    if (collided.has(name)) continue
    const existing = byName.get(name)
    if (existing === undefined) {
      byName.set(name, file)
      continue
    }
    if (existing === file) continue
    byName.delete(name)
    collided.add(name)
    diagnostics.push({
      level: 'warning',
      code: 'JEST_HASTE_COLLISION',
      message: [
        `jest-haste-map: Haste module naming collision: ${name}`,
        '  The following files share their name; please adjust your hasteImpl:',
        `    * <rootDir>${sep}${relative(project.rootDir, existing)}`,
        `    * <rootDir>${sep}${relative(project.rootDir, file)}`,
        '',
      ].join('\n'),
    })
  }
  const packages: Record<string, string> = {}
  for (const [name, file] of byName) packages[name] = dirname(file)
  return { packages, diagnostics }
}
