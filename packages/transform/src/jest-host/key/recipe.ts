// One recipe per supported transformer: what its output depends on, as inputs Provino reads itself.
// A recipe never loads the transformer; `base` is computed once per host and rule, and its
// `fileParts` once per file.
import { resolve } from 'node:path'
import type { JsonValue, SerializedTransform, TransformRequest } from '@provino/types'
import { hashParts } from '../../cache/fingerprint.ts'
import type { ImportStore } from '../../cache/import-store.ts'
import type { Declined, KeyContext, KeyInput, PackageRef } from './context.ts'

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
  /** The parts one file adds, or a decline. */
  fileParts(request: TransformRequest): readonly string[] | Declined
}

/** @internal */
export interface TransformerRecipe {
  /** The package's name, which is also the recipe's name. */
  readonly name: string
  readonly versions: readonly VersionLine[]
  base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined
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

/** The tag in front of every key Provino makes, so no transformer's own key can equal one. */
export const KEY_PREFIX = 'provino-key-v1:'

/** Whether `key` is one `recipeKey` made. */
export function isProvinoKey(key: string | null): boolean {
  return key?.startsWith(KEY_PREFIX) === true
}

export function recipeKey(
  recipe: TransformerRecipe,
  base: KeyBase,
  request: TransformRequest,
): string | Declined {
  const parts = base.fileParts(request)
  if ('declined' in parts) return parts
  return KEY_PREFIX + hashParts([recipe.name, base.digest, ...parts])
}
