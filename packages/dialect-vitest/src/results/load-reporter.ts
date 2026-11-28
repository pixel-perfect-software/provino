// A custom reporter module (`loadCustomReporterModule`, packages/vitest/src/node/reporters/utils.ts
// L19-L36): a path from the root or a package name, its default export a class made with the
// options. A package resolves from the root as an ES module import does (its `import` condition),
// and a TypeScript reporter loads on every supported Node: where Node doesn't strip types itself
// (22.15 without `--experimental-strip-types`) a load hook does, for the import alone.
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { VitestReporterHostError } from './reported-tasks.ts'
import type { VitestReporter } from './reporter-host.ts'

/** The specifier a bare name is imported as, so the hook resolves it from the root. */
const FROM_ROOT = 'provino-vitest-reporter:'

const TYPESCRIPT = /\.[cm]?tsx?$/

/** Whether Node strips TypeScript by itself (Node 23.6+, or 22 under the flag). */
function nodeStripsTypes(): boolean {
  return (
    (process.features as { readonly typescript?: unknown }).typescript !== undefined &&
    (process.features as { readonly typescript?: unknown }).typescript !== false
  )
}

/** Imports `url` with a bare name resolved from `root` and TypeScript stripped where Node doesn't. */
async function importFrom(url: string, root: string): Promise<{ readonly default?: unknown }> {
  const parentURL = pathToFileURL(join(root, 'package.json')).href
  const strip = !nodeStripsTypes()
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith(FROM_ROOT)) return next(specifier, context)
      return next(decodeURIComponent(specifier.slice(FROM_ROOT.length)), { ...context, parentURL })
    },
    load(target, context, next) {
      if (!strip || !target.startsWith('file:') || !TYPESCRIPT.test(target)) {
        return next(target, context)
      }
      const source = stripTypeScriptTypes(readFileSync(fileURLToPath(target), 'utf8'))
      return { format: target.endsWith('.cts') ? 'commonjs' : 'module', source, shortCircuit: true }
    },
  })
  try {
    return (await import(url)) as { readonly default?: unknown }
  } finally {
    hooks.deregister()
  }
}

/**
 * Loads a custom reporter module and makes it with its options. A module that can't be found or
 * throws as it loads, and one with no default export, is `VitestReporterHostError`
 * `VITEST_REPORTER_LOAD` with Vitest's text, naming the specifier as given (the cause attached).
 * @public
 */
export async function loadVitestReporter(
  specifier: string,
  options: Readonly<Record<string, unknown>>,
  root: string,
): Promise<VitestReporter> {
  const url =
    specifier.startsWith('.') || isAbsolute(specifier)
      ? pathToFileURL(resolve(root, specifier)).href
      : `${FROM_ROOT}${encodeURIComponent(specifier)}`
  let loaded: { readonly default?: unknown }
  try {
    loaded = await importFrom(url, root)
  } catch (cause) {
    throw new VitestReporterHostError(
      'VITEST_REPORTER_LOAD',
      `Failed to load custom Reporter from ${specifier}`,
      { cause },
    )
  }
  // A CommonJS module compiled from ES modules keeps its default under `default` again.
  let Reporter = loaded.default
  if (
    typeof Reporter === 'object' &&
    Reporter !== null &&
    (Reporter as { readonly __esModule?: unknown }).__esModule === true
  ) {
    Reporter = (Reporter as { readonly default?: unknown }).default
  }
  if (typeof Reporter !== 'function') {
    // reporters/utils.ts L31-L33 (a value that is no class fails Vitest's `new` next; one message).
    throw new VitestReporterHostError(
      'VITEST_REPORTER_LOAD',
      `Custom reporter loaded from ${specifier} was not the default export`,
    )
  }
  return new (Reporter as new (options: Readonly<Record<string, unknown>>) => VitestReporter)(
    options,
  )
}
