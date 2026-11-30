// Whether a check that records real runners must run because the lockfile moved something it
// loads. The goldens job re-records every fixture with real Jest and Vitest: a change to a package
// no recorder loads (a bench-only dependency) can't change a golden, but `pnpm-lock.yaml` and
// `pnpm-workspace.yaml` are always one of the job's inputs by path. This reads both files at the
// merge base and at HEAD and compares what the named importers resolve to.
//
// Fail closed: every read or parse problem, a missing importer, a lockfile version this was not
// written for, a dependency the lockfile doesn't describe and a diff with nothing to compare all
// answer "run".
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse, parseAllDocuments } from 'yaml'
import { fileAt, resolveBase } from './git.ts'

/** The lockfile format this reads. Another version might lay the resolution out differently. */
const LOCKFILE_VERSION = '9.0'

/** The two files' text at one commit. */
export interface ScopeFiles {
  readonly lockfile: string
  readonly workspace: string
}

/**
 * The answer for a check, with the reason the log prints.
 * @internal
 */
export interface ScopeDecision {
  readonly run: boolean
  readonly reason: string
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }
type JsonObject = { readonly [key: string]: Json }

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function bad(message: string): never {
  throw new Error(message)
}

function objectAt(parent: JsonObject, key: string, where: string): JsonObject {
  const value = parent[key]
  if (!isObject(value)) return bad(`${where} has no "${key}" table`)
  return value
}

/** The documents of a lockfile: pnpm writes its own self-install lock first, then the workspace's. */
function documents(text: string): JsonObject[] {
  const found: JsonObject[] = []
  for (const document of parseAllDocuments(text)) {
    if (document.errors.length > 0)
      bad(`the lockfile does not parse: ${document.errors[0]?.message}`)
    const value: unknown = document.toJS()
    if (isObject(value)) found.push(value)
  }
  return found
}

/** The document that describes the workspace: the one whose `importers` hold every root. */
function workspaceDocument(all: readonly JsonObject[], roots: readonly string[]): JsonObject {
  const found = all.filter((document) => {
    const importers = document.importers
    return isObject(importers) && roots.every((root) => isObject(importers[root]))
  })
  const [only, ...rest] = found
  if (only === undefined || rest.length > 0) {
    return bad(
      `expected one lockfile document with the importers ${roots.join(', ')}, found ${found.length}`,
    )
  }
  if (only.lockfileVersion !== LOCKFILE_VERSION) {
    return bad(`lockfileVersion ${JSON.stringify(only.lockfileVersion)} is not ${LOCKFILE_VERSION}`)
  }
  return only
}

/**
 * The pnpm that wrote the lockfile, from its first document's root importer: a pnpm bump means run.
 * The root importer's own dependencies stay out of the comparison on purpose: the root
 * `package.json` is a path trigger of its own, so a change there runs the check anyway.
 */
function packageManager(all: readonly JsonObject[]): Json {
  const importers = all[0]?.importers
  const root = isObject(importers) ? importers['.'] : undefined
  return (isObject(root) ? root.packageManagerDependencies : undefined) ?? null
}

const DEPENDENCY_TABLES: readonly string[] = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
]

/** The snapshot key a resolved version names: `1.2.3(peer)` of `name`, or an alias's `other@1.2.3`. */
function snapshotKey(name: string, version: string, snapshots: JsonObject): string {
  for (const key of [/^\d/.test(version) ? `${name}@${version}` : version, `${name}@${version}`]) {
    if (Object.hasOwn(snapshots, key)) return key
  }
  return bad(`no snapshot for ${name}@${version}`)
}

/** `name@1.2.3(peer)` is the package `name@1.2.3`. */
function packageKey(key: string): string {
  const peers = key.indexOf('(')
  return peers === -1 ? key : key.slice(0, peers)
}

/**
 * What the roots resolve to: each importer reachable from them through `link:` (its resolved
 * versions, not its specifiers), and every snapshot and package entry reachable from those, plus
 * the pnpm version and every top-level setting. A catalog is left out: it only matters through the
 * versions it gave.
 */
function closure(text: string, roots: readonly string[]): Json {
  const all = documents(text)
  const lock = workspaceDocument(all, roots)
  const importers = objectAt(lock, 'importers', 'the lockfile')
  const snapshots = objectAt(lock, 'snapshots', 'the lockfile')
  const packages = objectAt(lock, 'packages', 'the lockfile')
  const outImporters: Record<string, Json> = {}
  const outSnapshots: Record<string, Json> = {}
  const outPackages: Record<string, Json> = {}

  // Snapshots name their dependencies by resolved version, never by `link:`.
  const walk = (name: string, version: string): void => {
    const key = snapshotKey(name, version, snapshots)
    if (key in outSnapshots) return
    const entry = snapshots[key] as Json
    outSnapshots[key] = entry
    const pkg = packages[packageKey(key)]
    if (pkg === undefined) bad(`no package entry for ${key}`)
    outPackages[packageKey(key)] = pkg
    if (!isObject(entry)) return
    for (const table of ['dependencies', 'optionalDependencies']) {
      const deps = entry[table]
      if (!isObject(deps)) continue
      for (const [dep, resolved] of Object.entries(deps)) {
        if (typeof resolved !== 'string') bad(`${key} has a non-text ${table} entry`)
        walk(dep, resolved)
      }
    }
  }

  const pending: string[] = [...roots]
  const resolveTable = (at: string, table: string, value: Json): Json => {
    if (!isObject(value)) return bad(`${at} has a non-table ${table}`)
    const versions: Record<string, Json> = {}
    for (const [name, dep] of Object.entries(value)) {
      const version = isObject(dep) ? dep.version : undefined
      if (typeof version !== 'string') return bad(`${at} has no resolved version for ${name}`)
      versions[name] = version
      // Only an importer links to another importer.
      if (version.startsWith('link:')) pending.push(path.posix.join(at, version.slice(5)))
      else walk(name, version)
    }
    return versions
  }
  for (let at = pending.shift(); at !== undefined; at = pending.shift()) {
    if (at in outImporters) continue
    const importer = importers[at]
    if (!isObject(importer)) return bad(`the lockfile has no importer ${at}`)
    const resolved: Record<string, Json> = {}
    outImporters[at] = resolved
    for (const [table, value] of Object.entries(importer)) {
      resolved[table] = DEPENDENCY_TABLES.includes(table) ? resolveTable(at, table, value) : value
    }
  }

  const settings: Record<string, Json> = {}
  for (const [key, value] of Object.entries(lock)) {
    if (!['importers', 'snapshots', 'packages', 'catalogs'].includes(key)) settings[key] = value
  }
  return {
    packageManager: packageManager(all),
    settings,
    importers: outImporters,
    snapshots: outSnapshots,
    packages: outPackages,
  }
}

/** `pnpm-workspace.yaml` without its catalogs, whose effect is in the lockfile's versions. */
function workspaceWithoutCatalogs(text: string): JsonObject {
  const value: unknown = parse(text)
  if (!isObject(value)) return bad('pnpm-workspace.yaml is not a mapping')
  const { catalog: _catalog, catalogs: _catalogs, ...rest } = value
  return rest
}

/**
 * Whether a check that loads the packages of `importers` (workspace paths such as
 * `packages/harness`) must run, from the two files at the merge base and at HEAD.
 * @internal
 */
export function closureDecision(
  base: ScopeFiles,
  head: ScopeFiles,
  importers: readonly string[],
): ScopeDecision {
  const label = importers.join(', ')
  if (base.lockfile === head.lockfile && base.workspace === head.workspace) {
    return { run: false, reason: 'neither pnpm-lock.yaml nor pnpm-workspace.yaml changed' }
  }
  try {
    if (
      !isDeepStrictEqual(
        workspaceWithoutCatalogs(base.workspace),
        workspaceWithoutCatalogs(head.workspace),
      )
    ) {
      return { run: true, reason: 'pnpm-workspace.yaml changed outside its catalogs' }
    }
    if (!isDeepStrictEqual(closure(base.lockfile, importers), closure(head.lockfile, importers))) {
      return { run: true, reason: `what ${label} resolves to changed in pnpm-lock.yaml` }
    }
    return { run: false, reason: `nothing ${label} resolves to changed in pnpm-lock.yaml` }
  } catch (error) {
    return { run: true, reason: `could not compare the lockfiles (${messageOf(error)})` }
  }
}

function read(cwd: string, ref: string, file: string): string {
  return fileAt(cwd, ref, file) ?? bad(`${file} does not exist at ${ref}`)
}

/**
 * `closureDecision` for HEAD against its merge base with `baseRef` in the repository at `cwd`.
 * Any git failure, and a merge base that is HEAD (a tag, a schedule, a commit already in the base:
 * nothing to compare), is "run".
 * @internal
 */
export function decideFromGit(
  cwd: string,
  baseRef: string,
  importers: readonly string[],
): ScopeDecision {
  try {
    const head = resolveBase(cwd, 'HEAD')
    const base = resolveBase(cwd, baseRef)
    if (base === head) return { run: true, reason: 'the merge base is HEAD, so there is no diff' }
    const at = (ref: string): ScopeFiles => ({
      lockfile: read(cwd, ref, 'pnpm-lock.yaml'),
      workspace: read(cwd, ref, 'pnpm-workspace.yaml'),
    })
    return closureDecision(at(base), at(head), importers)
  } catch (error) {
    return { run: true, reason: `could not read the files from git (${messageOf(error)})` }
  }
}
