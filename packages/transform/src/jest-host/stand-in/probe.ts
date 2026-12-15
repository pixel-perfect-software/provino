// The reads a stand-in file's guards make across files, over a `KeyContext`: what a project import's
// name declares (one `export { X } from` deep) and whether an import resolves only to a declaration
// file. A relative specifier resolves as the cache key's import closure does (`moduleCandidates`:
// TypeScript's extension swaps, `moduleSuffixes`, a directory's `index`, a manifest's entry), and a
// bare one a tsconfig `paths` pattern or `baseUrl` names is a project file resolved the same way.
// Anything this can't read is `unknown`, which sends the file to ts-jest. `reads` hashes everything
// those answers rest on, for the file's cache key.
import { dirname, extname, resolve } from 'node:path'
import type { Program, Statement } from 'oxc-parser'
import { hashParts } from '../../cache/fingerprint.ts'
import { parseSync } from '../../internal/parse-sync.ts'
import type { KeyContext } from '../key/context.ts'
import {
  isRelative,
  moduleCandidates,
  moduleSuffixesOf,
  pathBases,
  scanSpecifiers,
} from '../key/import-graph.ts'
import type { TsconfigInfo } from '../key/tsconfig-chain.ts'
import {
  type GuardProbe,
  type ImportedDeclaration,
  newDeclarationNotes,
  noteDeclaration,
  settledKinds,
} from './guards.ts'

/** The guards' reads, and a digest of everything they rest on. */
export interface StandInProbe extends GuardProbe {
  /** A hash of every file and probe result the guards read for a file with this `source`. */
  reads(source: string): string
}

function isDeclarationFile(path: string): boolean {
  return /\.d\.[cm]?ts$/.test(path)
}

function langOf(path: string): 'ts' | 'tsx' | 'js' | 'jsx' {
  if (/\.[cm]?ts$/.test(path)) return 'ts'
  if (path.endsWith('.tsx')) return 'tsx'
  if (path.endsWith('.jsx')) return 'jsx'
  return 'js'
}

/** What a module exports that the guards read: kinds by name, the default's, and its re-exports. */
export interface Surface {
  readonly kinds: ReadonlyMap<string, ImportedDeclaration>
  readonly defaultKind: ImportedDeclaration
  /** `export { local as exported } from 'specifier'`, by exported name. */
  readonly reExports: ReadonlyMap<string, { readonly specifier: string; readonly local: string }>
}

const UNREADABLE: Surface = { kinds: new Map(), defaultKind: 'unknown', reExports: new Map() }

function surfaceOfProgram(program: Program): Surface {
  const notes = newDeclarationNotes()
  let defaultKind: ImportedDeclaration = 'unknown'
  const reExports = new Map<string, { specifier: string; local: string }>()
  for (const statement of program.body) {
    if (statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration as unknown as Statement
      if (declaration.type === 'ClassDeclaration') defaultKind = 'class'
      else if (declaration.type === 'TSInterfaceDeclaration') defaultKind = 'interface'
      continue
    }
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration !== null) noteDeclaration(notes, statement.declaration)
      if (statement.source !== null) {
        for (const specifier of statement.specifiers) {
          const name = (node: typeof specifier.exported): string =>
            node.type === 'Identifier' ? node.name : node.value
          reExports.set(name(specifier.exported), {
            specifier: statement.source.value,
            local: name(specifier.local),
          })
        }
      }
      continue
    }
    noteDeclaration(notes, statement)
  }
  return { kinds: settledKinds(notes), defaultKind, reExports }
}

/** What a module declares, by path: the table a rule keeps for its probes, which a `forget` drops. */
export type SurfaceTable = Map<string, Surface>

function surfaceOf(table: SurfaceTable, path: string, text: string): Surface {
  const known = table.get(path)
  if (known !== undefined) return known
  let surface = UNREADABLE
  try {
    const parsed = parseSync(path, text, { lang: langOf(path), sourceType: 'module' })
    if (parsed.errors.length === 0) surface = surfaceOfProgram(parsed.program)
  } catch {
    // An unreadable module answers `unknown`.
  }
  table.set(path, surface)
  return surface
}

/**
 * A probe for the guards of one file. Results are memoised per module, so one file's guards read
 * each target once. `tsconfig` is the rule's: its `paths`, `baseUrl` and `moduleSuffixes`.
 * `surfaces` holds what each module declares; a rule passes the same table to every probe it
 * makes, and the host's `forget` makes a new rule state (and so a new table).
 */
export function createGuardProbe(
  ctx: KeyContext,
  filename: string,
  tsconfig: TsconfigInfo | null = null,
  surfaces: SurfaceTable = new Map(),
): StandInProbe {
  const suffixes = moduleSuffixesOf(tsconfig?.compilerOptions ?? {})
  const bases = new Map<string, readonly string[]>()
  const candidates = new Map<string, readonly string[]>()
  const found = new Map<string, readonly string[]>()

  /** The paths a specifier names before TypeScript's extension swaps: none for a package. */
  function basesOf(specifier: string, from: string): readonly string[] {
    const memo = `${from}\0${specifier}`
    let known = bases.get(memo)
    if (known === undefined) {
      known = isRelative(specifier)
        ? [resolve(dirname(from), specifier)]
        : pathBases(tsconfig, specifier, from).bases
      bases.set(memo, known)
    }
    return known
  }

  /** The files a specifier could be, in TypeScript's order, whether or not they exist. */
  function candidatesOf(specifier: string, from: string): readonly string[] {
    const memo = `${from}\0${specifier}`
    let known = candidates.get(memo)
    if (known === undefined) {
      known = basesOf(specifier, from).flatMap((base) => moduleCandidates(ctx, base, suffixes))
      candidates.set(memo, known)
    }
    return known
  }

  /** The existing files a specifier could be, in TypeScript's order. */
  function filesOf(specifier: string, from: string): readonly string[] {
    const memo = `${from}\0${specifier}`
    let files = found.get(memo)
    if (files === undefined) {
      files = candidatesOf(specifier, from).filter((path) => ctx.isFile(path))
      found.set(memo, files)
    }
    return files
  }

  function kindIn(path: string, name: string, depth: number): ImportedDeclaration {
    const text = ctx.readText(path)
    if (text === null) return 'unknown'
    const surface = surfaceOf(surfaces, path, text)
    if (name === 'default') return surface.defaultKind
    const own = surface.kinds.get(name)
    if (own !== undefined) return own
    if (depth > 0) return 'unknown'
    const reExport = surface.reExports.get(name)
    if (reExport === undefined) return 'unknown'
    const target = filesOf(reExport.specifier, path)[0]
    return target === undefined ? 'unknown' : kindIn(target, reExport.local, depth + 1)
  }

  const reads = (source: string): string => {
    const parts: string[] = []
    const read = (specifier: string, from: string, depth: number): void => {
      if (basesOf(specifier, from).length === 0) return
      const files = filesOf(specifier, from)
      parts.push(`${depth}:${specifier}`, ...files)
      const first = files[0]
      if (first === undefined) return
      const text = ctx.readText(first)
      if (text === null) return
      parts.push(hashParts([text]))
      // `classify` follows one `export … from`, so the files those name are read too.
      if (depth === 0 && extname(first) !== '.json') {
        for (const next of scanSpecifiers(first, text)) read(next, first, depth + 1)
      }
    }
    for (const specifier of scanSpecifiers(filename, source)) read(specifier, filename, 0)
    return hashParts(parts)
  }

  return {
    classify(specifier, name) {
      const target = filesOf(specifier, filename)[0]
      return target === undefined ? 'unknown' : kindIn(target, name, 0)
    },
    project(specifier) {
      if (isRelative(specifier)) return true
      const { bases: named, matchedPaths } = pathBases(tsconfig, specifier, filename)
      return matchedPaths || (named.length > 0 && filesOf(specifier, filename).length > 0)
    },
    declarationOnly(specifier) {
      let declaration = false
      for (const path of candidatesOf(specifier, filename)) {
        if (!ctx.isFile(path)) continue
        if (!isDeclarationFile(path)) return false
        declaration = true
      }
      return declaration
    },
    reads,
  }
}
