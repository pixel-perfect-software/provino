// Jest's haste packages (jest-haste-map 30.5): every `package.json` with a `name` under the
// project's `roots`, outside `node_modules`, is registered by that name (`worker.ts` L49-L62), and
// jest-resolve falls back to `<that package's directory>/<rest>` when normal resolution misses
// `name/rest` (`resolver.ts` L294-L305, `_getHasteModulePath` L509-L516). The crawl follows
// `createHasteMap` (jest-runtime `index.ts` L329-L368): files with an extension in
// `moduleFileExtensions`, so only when `json` is one; `modulePathIgnorePatterns` (and a
// `cacheDirectory` inside `rootDir`) joined into one pattern over the absolute path, with
// jest-haste-map's `.git`, `.hg` and `.sl` directories added (`index.ts` L107-L109, L248-L261);
// every path containing `/node_modules/` left out, whatever `haste.retainAllFiles` says (a retained
// file is never processed: `index.ts` `_processFile`). A directory reached through a symlink is
// never entered (the `find` crawler's `-type f`/`-type l` and the walker's `stat` both report it
// as a directory, which neither lists); a symlinked `package.json` counts only under
// `haste.enableSymlinks`. A name two files share is a collision (`lib/FileProcessor.ts`
// L91-L127): Jest warns once, with this text, and the name has no package.
//
// The same crawl lists Jest's manual mocks (D266): every file under any `__mocks__` directory
// whose extension is one of `moduleFileExtensions` (`createHasteMap`'s `mocksPattern` and
// `extensions`, jest-runtime `index.ts` L350-L357), named by its path after the first
// `/__mocks__/` without its extension (`getMockName.ts`), as `lib/FileProcessor.ts` L212-L249
// registers it. A name two files share warns with jest-haste-map's text and keeps the later file,
// as its `mocks.set` does (Jest's order is its crawl's, Provino's the sorted path order).
// jest-haste-map's `ModuleMap.getMockModule` also answers `name` with `name/index`, so a
// `<name>/index` file is entered under `name` too, unless `name` has a file of its own.
//
// A directory is pruned, not walked and filtered, as jest-haste-map's walker prunes one
// (`lib/walk.ts`, fdir's `exclude`): `node_modules` and the VCS directories by name, and a
// directory the ignore pattern matches with a trailing separator, when the pattern can match no
// less of a longer path (no `$`, lookahead or word boundary), so the files left out are exactly
// those the per-file filter would leave out.
import { type Dirent, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, sep } from 'node:path'
import type { Diagnostic } from '@provino/types'
import type { JestProjectConfig } from './types.ts'

const NODE_MODULES = `${sep}node_modules${sep}`
const PACKAGE_JSON = `${sep}package.json`
const MOCKS = `${sep}__mocks__${sep}`
/** jest-haste-map's `VCS_DIRECTORIES`, always ignored. */
const VCS_DIRECTORIES: ReadonlySet<string> = new Set(['.git', '.hg', '.sl'])
const VCS_SEGMENTS = [...VCS_DIRECTORIES].map((name) => `${sep}${name}${sep}`)
/** A pattern part that can stop matching when the path grows: an end anchor, a lookahead, `\b`. */
const NOT_PREFIX_CLOSED = /\$|\(\?[=!]|\\[bB]/

/**
 * What the crawl found: each package name registered once, to its directory; each manual mock name
 * to its file; and a warning per package collision and per duplicate mock.
 */
export interface HastePackages {
  readonly packages: Readonly<Record<string, string>>
  readonly mocks: Readonly<Record<string, string>>
  readonly diagnostics: readonly Diagnostic[]
}

/** Lists a directory's entries; the crawl's only directory read, so a test can count them. */
export type ReadDirectory = (directory: string) => readonly Dirent[]

const readDirectory: ReadDirectory = (directory) => readdirSync(directory, { withFileTypes: true })

/** What the crawl leaves out: `file` is tested on each `package.json`, `directory` prunes. */
interface Ignore {
  readonly file: RegExp | null
  readonly directory: RegExp | null
}

/** The pattern of `parts`, or `null` for none or for one that is no regular expression. */
function patternOf(parts: readonly string[]): RegExp | null {
  if (parts.length === 0) return null
  try {
    return new RegExp(parts.join('|'))
  } catch {
    // Jest's normalize has already refused a pattern that is no regular expression.
    return null
  }
}

/** The ignore pattern `createHasteMap` builds, and the parts of it that may prune a directory. */
function ignoreOf(project: JestProjectConfig): Ignore {
  const parts = [...project.modulePathIgnorePatterns]
  if (project.cacheDirectory.startsWith(project.rootDir + sep)) parts.push(project.cacheDirectory)
  const file = patternOf(parts)
  if (file === null) return { file, directory: null }
  return { file, directory: patternOf(parts.filter((part) => !NOT_PREFIX_CLOSED.test(part))) }
}

/** What one crawl collects. */
interface Crawl {
  readonly ignore: Ignore
  readonly enableSymlinks: boolean
  readonly readdir: ReadDirectory
  /** Whether `package.json` files count: `moduleFileExtensions` has `json`. */
  readonly packageJson: boolean
  /** The extensions a mock file may have, with the dot. */
  readonly mockExtensions: ReadonlySet<string>
  readonly packages: string[]
  readonly mocks: string[]
}

/**
 * Every `package.json` and every `__mocks__` file under `directory` the haste map would read, in
 * a stable order.
 */
function crawl(directory: string, state: Crawl): void {
  const { ignore, enableSymlinks, readdir } = state
  let entries: Dirent[]
  try {
    entries = [...readdir(directory)]
  } catch {
    return
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || VCS_DIRECTORIES.has(entry.name)) continue
      if (ignore.directory?.test(path + sep) === true) continue
      crawl(path, state)
      continue
    }
    const isPackage = state.packageJson && entry.name === 'package.json'
    const isMock = path.includes(MOCKS) && state.mockExtensions.has(extname(entry.name))
    if (!isPackage && !isMock) continue
    if (entry.isSymbolicLink()) {
      if (!enableSymlinks) continue
      try {
        if (!statSync(path).isFile()) continue
      } catch {
        continue
      }
    } else if (!entry.isFile()) {
      continue
    }
    if (path.includes(NODE_MODULES)) continue
    if (VCS_SEGMENTS.some((segment) => path.includes(segment))) continue
    if (ignore.file?.test(path) === true) continue
    if (isPackage && path.endsWith(PACKAGE_JSON)) state.packages.push(path)
    if (isMock) state.mocks.push(path)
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

/** `getMockName`: the path after the first `/__mocks__/`, without its extension, with `/`. */
function mockName(path: string): string {
  const [, under = ''] = path.split(MOCKS)
  const extension = extname(under)
  return (extension === '' ? under : under.slice(0, -extension.length)).replaceAll('\\', '/')
}

/** The manual mocks by name, and jest-haste-map's warning for each duplicate. */
function mocksOf(
  project: JestProjectConfig,
  files: readonly string[],
): { readonly mocks: Readonly<Record<string, string>>; readonly diagnostics: Diagnostic[] } {
  const byName = new Map<string, string>()
  const diagnostics: Diagnostic[] = []
  for (const file of files) {
    const name = mockName(file)
    const existing = byName.get(name)
    if (existing !== undefined && existing !== file) {
      diagnostics.push({
        level: 'warning',
        code: 'JEST_HASTE_DUPLICATE_MOCK',
        message: [
          `jest-haste-map: duplicate manual mock found: ${name}`,
          '  The following files share their name; please delete one of them:',
          `    * <rootDir>${sep}${relative(project.rootDir, existing)}`,
          `    * <rootDir>${sep}${relative(project.rootDir, file)}`,
          '',
        ].join('\n'),
      })
    }
    byName.set(name, file)
  }
  const mocks: Record<string, string> = {}
  for (const [name, file] of byName) mocks[name] = file
  for (const [name, file] of byName) {
    if (!name.endsWith('/index')) continue
    const bare = name.slice(0, -'/index'.length)
    if (bare !== '' && !byName.has(bare)) mocks[bare] = file
  }
  return { mocks, diagnostics }
}

/**
 * The haste map of one project as far as Provino reads it: its packages (name to directory, none
 * when `moduleFileExtensions` has no `json`), its manual mocks (name to file) and the warnings
 * Jest prints for a package collision or a duplicate mock. `readdir` lists a directory (a test
 * counts them).
 */
export function hastePackages(
  project: JestProjectConfig,
  readdir: ReadDirectory = readDirectory,
): HastePackages {
  const state: Crawl = {
    ignore: ignoreOf(project),
    enableSymlinks: project.haste.enableSymlinks === true,
    readdir,
    packageJson: project.moduleFileExtensions.includes('json'),
    mockExtensions: new Set(project.moduleFileExtensions.map((extension) => `.${extension}`)),
    packages: [],
    mocks: [],
  }
  for (const root of project.roots) crawl(root, state)
  const files = state.packages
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
  const manual = mocksOf(project, state.mocks)
  return { packages, mocks: manual.mocks, diagnostics: [...diagnostics, ...manual.diagnostics] }
}
