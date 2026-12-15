// Which transformer a rule names, from the package.json above its module: the package's name and
// a release line whose source was read. Anything else (another package, another version, a wrapper
// such as a framework's preset) is unknown, and the host loads it and calls its own `getCacheKey`.
import { babelJestRecipe } from './babel-jest.ts'
import type { KeyContext, PackageRef } from './context.ts'
import { esbuildJestRecipe } from './esbuild-jest.ts'
import type { TransformerRecipe, VersionLine } from './recipe.ts'
import { swcJestRecipe } from './swc-jest.ts'
import { tsJestRecipe } from './ts-jest.ts'

const RECIPES: readonly TransformerRecipe[] = [
  tsJestRecipe,
  babelJestRecipe,
  swcJestRecipe,
  esbuildJestRecipe,
]

function parseVersion(version: string): [number, number, number] | null {
  const found = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (found === null) return null
  return [Number(found[1]), Number(found[2]), Number(found[3])]
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < 3; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/** Whether `version` is a release (no pre-release tag) inside `line`. */
export function inLine(version: string, line: VersionLine): boolean {
  const parsed = parseVersion(version)
  return parsed !== null && compare(parsed, line.from) >= 0 && compare(parsed, line.below) < 0
}

/** A recognised transformer: its recipe and the package it came from. */
export interface Recognised {
  readonly recipe: TransformerRecipe
  readonly pkg: PackageRef
}

/** `null` when the module at `modulePath` is not a transformer a recipe was written for. */
export function recognize(modulePath: string, ctx: KeyContext): Recognised | null {
  // The real path: a linked install's package, and the packages it depends on, are the real ones.
  const pkg = ctx.nearestPackage(ctx.realpath(modulePath))
  if (pkg === null) return null
  const recipe = RECIPES.find((candidate) => candidate.name === pkg.name)
  if (recipe === undefined) return null
  return recipe.versions.some((line) => inLine(pkg.version, line)) ? { recipe, pkg } : null
}
