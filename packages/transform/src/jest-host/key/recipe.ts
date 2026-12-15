// One recipe per supported transformer: what its output depends on, as inputs Provino reads itself.
// A recipe never loads the transformer; `base` is computed once per host and rule, and its
// `fileParts` once per file.
import { isAbsolute, join, resolve } from 'node:path'
import type { JsonValue, SerializedTransform, TransformRequest } from '@provino/types'
import { hashParts, stableJson } from '../../cache/fingerprint.ts'
import type { ImportStore } from '../../cache/import-store.ts'
import {
  createInputList,
  type Declined,
  envParts,
  type InputList,
  isDeclined,
  type KeyContext,
  type KeyInput,
  type PackageRef,
} from './context.ts'

/** A release line a recipe's source was read for: `from` up to (not including) `below`. */
export interface VersionLine {
  readonly from: readonly [number, number, number]
  readonly below: readonly [number, number, number]
}

/** What a recipe is given for one rule. */
export interface RecipeInput {
  readonly rule: SerializedTransform
  readonly config: Readonly<Record<string, JsonValue>>
  readonly configString: string
  /** The transformer module's path. */
  readonly modulePath: string
  readonly pkg: PackageRef
  /** Where a recipe that walks imports keeps what it parsed, or `null` for nowhere. */
  readonly importStore: ImportStore | null
}

/** Everything about a rule besides one file. */
export interface KeyBase {
  /** A hash of every input in `inputs`. */
  readonly digest: string
  /** What was read, so a test can assert on each input. */
  readonly inputs: readonly KeyInput[]
  /** The environment variables the inputs read: their values join each file's key, read then. */
  readonly envNames: readonly string[]
  /** The parts one file adds, or a decline. */
  fileParts(request: TransformRequest): readonly string[] | Declined
}

/** @internal */
export interface TransformerRecipe {
  /** The package's name, which is also the recipe's name. */
  readonly name: string
  readonly versions: readonly VersionLine[]
  base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined
  /**
   * Set when the transformer writes `Error.prepareStackTrace` as it transforms and the text of a
   * test's errors is the same whether it ran in the worker or in the transform service. `reason`
   * says why, from the transformer's source. A recognised transformer that writes a formatter
   * without this is run in the worker's own realm, as an unknown one is.
   */
  readonly transformWrites?: { readonly reason: string }
  /** Environment a transformer's constructor sets as it loads, replayed when the host is made. */
  readonly loadEffects?: { readonly env: Readonly<Record<string, string>> }
}

/** `value` as a plain record, or `null`. */
export function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/** The package name of a module specifier (`@scope/name/sub` is `@scope/name`). */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier)
}

/** A path from a config: `<rootDir>` expanded, a relative one taken from `rootDir`. */
export function fromRootDir(path: string, rootDir: string): string {
  return resolve(rootDir, path.replaceAll('<rootDir>', rootDir))
}

/**
 * A path from a config as ts-jest resolves it (`resolvePath`): `<rootDir>` expanded against
 * `rootDir`, an absolute path as is, any other against Jest's `cwd`.
 */
export function fromConfigCwd(path: string, rootDir: string, cwd: string): string {
  if (path.startsWith('<rootDir>')) return resolve(join(rootDir, path.slice(9)))
  return isAbsolute(path) ? path : resolve(cwd, path)
}

/** Jest's project `cwd` for a recipe: the config's, else the context's. */
export function configCwd(config: Readonly<Record<string, unknown>>, ctx: KeyContext): string {
  return typeof config.cwd === 'string' ? config.cwd : ctx.cwd
}

/**
 * The transformer itself as an input: the real path of its module, its package's version and the
 * entry file's content (so a patch in place with the version unchanged still misses).
 */
export function recordTransformer(inputs: InputList, input: RecipeInput, ctx: KeyContext): void {
  const real = ctx.realpath(input.modulePath)
  inputs.value('transformer', real)
  inputs.value('version', input.pkg.version)
  inputs.file(real)
}

/** The project's `rootDir`, else `fallback`. */
export function rootDirOf(config: Readonly<Record<string, unknown>>, fallback: string): string {
  return typeof config.rootDir === 'string' ? config.rootDir : fallback
}

/**
 * Starts a rule's inputs with what every recipe records first: the transformer, then each of
 * `before`, the rule's options, the project config (`config`, else its stable text) and `rootDir`.
 */
export function startInputs(
  input: RecipeInput,
  ctx: KeyContext,
  rootDir: string,
  extra: {
    readonly before?: readonly (readonly [name: string, value: string])[]
    readonly config?: string
  } = {},
): InputList {
  const inputs = createInputList(ctx)
  recordTransformer(inputs, input, ctx)
  for (const [name, value] of extra.before ?? []) inputs.value(name, value)
  inputs.value('options', stableJson(input.rule.options))
  inputs.value('config', extra.config ?? input.configString)
  inputs.value('rootDir', rootDir)
  return inputs
}

/** What every recipe's per-file key starts with: the path, the source and whether it is instrumented. */
export function fileHead(request: TransformRequest): string[] {
  return [request.filename, request.source, request.instrument ? 'instrument' : 'plain']
}

/** The tag in front of every key Provino makes, so no transformer's own key can equal one. */
const KEY_PREFIX = 'provino-key-v1:'

export function recipeKey(
  recipe: TransformerRecipe,
  base: KeyBase,
  request: TransformRequest,
  ctx: KeyContext,
): string | Declined {
  const parts = base.fileParts(request)
  if (isDeclined(parts)) return parts
  return (
    KEY_PREFIX + hashParts([recipe.name, base.digest, ...envParts(ctx, base.envNames), ...parts])
  )
}
