// The reads a stand-in file's guards make across files, over a `KeyContext`: what a relative
// import's name declares (one `export { X } from` deep) and whether a relative import resolves
// only to a declaration file. Resolution is TypeScript's file probing for a relative specifier:
// the extensions in its order, a `.js` specifier standing for its TypeScript sources, a directory's
// `index`. Anything this can't read is `unknown`, which sends the file to ts-jest.
import { dirname, extname, join, resolve } from 'node:path'
import type { Program, Statement } from 'oxc-parser'
import { parseSync } from '../../internal/parse-sync.ts'
import type { KeyContext } from '../key/context.ts'
import type { GuardProbe, ImportedDeclaration } from './guards.ts'

const SOURCE_ENDINGS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
const DECLARATION_ENDINGS = ['.d.ts', '.d.mts', '.d.cts']
const SWAPS: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts', '.d.mts'],
  '.cjs': ['.cts', '.d.cts'],
}

/** The files a relative `specifier` could be, in TypeScript's order. */
function candidates(specifier: string, from: string): string[] {
  const base = resolve(dirname(from), specifier)
  const extension = extname(base)
  const stem = extension === '' ? base : base.slice(0, -extension.length)
  const out = [base]
  for (const swap of SWAPS[extension] ?? []) out.push(stem + swap)
  for (const ending of [...SOURCE_ENDINGS, ...DECLARATION_ENDINGS]) out.push(base + ending)
  for (const ending of [...SOURCE_ENDINGS, ...DECLARATION_ENDINGS]) {
    out.push(join(base, `index${ending}`))
  }
  return out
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

/** What `statement` declares under `name`, or `null` when it doesn't declare it. */
function declares(statement: Statement, name: string): ImportedDeclaration | null {
  switch (statement.type) {
    case 'ClassDeclaration':
      return statement.id?.name === name ? 'class' : null
    case 'TSInterfaceDeclaration':
      return statement.id.name === name ? 'interface' : null
    case 'TSEnumDeclaration':
      return statement.id.name === name ? 'enum' : null
    case 'TSTypeAliasDeclaration':
      return statement.id.name === name ? 'alias' : null
    default:
      return null
  }
}

/** The names a module's own top-level declarations give `name`; an enum or alias decides. */
function localKind(program: Program, name: string): ImportedDeclaration | null {
  let kind: ImportedDeclaration | null = null
  for (const statement of program.body) {
    const inner =
      (statement.type === 'ExportNamedDeclaration' && statement.declaration !== null
        ? statement.declaration
        : statement.type === 'ExportDefaultDeclaration'
          ? (statement.declaration as unknown as Statement)
          : statement) ?? statement
    const found = declares(inner, name)
    if (found === null) continue
    if (kind === null || found === 'enum' || found === 'alias') kind = found
  }
  return kind
}

/**
 * A probe for the guards of one file. `classify` and `declarationOnly` memoise per module, so one
 * file's guards read each target once. `forget` is the context's: a new probe is made per call.
 */
export function createGuardProbe(ctx: KeyContext, filename: string): GuardProbe {
  const resolved = new Map<string, string | null>()
  const programs = new Map<string, Program | null>()

  function resolveSource(specifier: string, from: string): string | null {
    const memo = `${from}\0${specifier}`
    let found = resolved.get(memo)
    if (found === undefined) {
      found = candidates(specifier, from).find((path) => ctx.readText(path) !== null) ?? null
      resolved.set(memo, found)
    }
    return found
  }

  function programOf(path: string): Program | null {
    let program = programs.get(path)
    if (program === undefined) {
      const text = ctx.readText(path)
      try {
        const parsed =
          text === null ? null : parseSync(path, text, { lang: langOf(path), sourceType: 'module' })
        program = parsed === null || parsed.errors.length > 0 ? null : parsed.program
      } catch {
        program = null
      }
      programs.set(path, program)
    }
    return program
  }

  function kindIn(path: string, name: string, depth: number): ImportedDeclaration {
    const program = programOf(path)
    if (program === null) return 'unknown'
    if (name === 'default') {
      for (const statement of program.body) {
        if (statement.type !== 'ExportDefaultDeclaration') continue
        const declaration = statement.declaration as unknown as Statement
        if (declaration.type === 'ClassDeclaration') return 'class'
        if (declaration.type === 'TSInterfaceDeclaration') return 'interface'
      }
      return 'unknown'
    }
    const own = localKind(program, name)
    if (own !== null) return own
    if (depth > 0) return 'unknown'
    for (const statement of program.body) {
      if (statement.type !== 'ExportNamedDeclaration' || statement.source === null) continue
      for (const specifier of statement.specifiers) {
        const exported =
          specifier.exported.type === 'Identifier'
            ? specifier.exported.name
            : specifier.exported.value
        if (exported !== name) continue
        const local =
          specifier.local.type === 'Identifier' ? specifier.local.name : specifier.local.value
        const target = resolveSource(statement.source.value, path)
        return target === null ? 'unknown' : kindIn(target, local, depth + 1)
      }
    }
    return 'unknown'
  }

  return {
    classify(specifier, name) {
      const target = resolveSource(specifier, filename)
      return target === null ? 'unknown' : kindIn(target, name, 0)
    },
    declarationOnly(specifier) {
      const found = candidates(specifier, filename).filter((path) => ctx.readText(path) !== null)
      return found.length > 0 && found.every(isDeclarationFile)
    },
  }
}
