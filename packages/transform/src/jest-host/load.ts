// Loading a Jest transformer module: from its own path (the project's install), with Jest's
// `requireOrImportModule` interop, calling `createTransformer` once per rule with the rule's options.
// The eager form (`import()`, awaited) serves any transformer, an async factory included. The lazy
// form (`require`, synchronous) serves the four recognised ones, whose factories are synchronous,
// from the first miss.
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { JestTransformer, SerializedTransformConfig } from '@provino/types'
import { TransformError } from '../errors.ts'

type Rule = SerializedTransformConfig['rules'][number]

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasFunction(value: unknown, key: string): boolean {
  return isRecord(value) && typeof value[key] === 'function'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Where a rule's `transformer.module` is on disk, for messages and the cache fingerprint. */
export function locationOf(module: string): string {
  return module.startsWith('file:') ? fileURLToPath(module) : module
}

/**
 * Jest's `requireOrImportModule` with its default interop: an ES module's `default`, else
 * `module.exports`; an ES module with only a named `createTransformer` is used as it is.
 */
function unwrap(namespace: Record<string, unknown>): unknown {
  let exported: unknown = 'default' in namespace ? namespace.default : namespace
  if (isRecord(exported) && exported.__esModule === true && 'default' in exported) {
    exported = exported.default
  }
  if (!hasFunction(exported, 'createTransformer') && hasFunction(namespace, 'createTransformer')) {
    return namespace
  }
  return exported
}

export function invalidTransformer(path: string): TransformError {
  return new TransformError(
    'TRANSFORM_TRANSFORMER_INVALID',
    `Jest: a transformer's \`process\` function must be defined, and it must be a function or a module with a \`createTransformer\` function (\`${path}\`).`,
  )
}

function factoryFailed(path: string, cause: unknown): TransformError {
  return new TransformError(
    'TRANSFORM_TRANSFORMER_LOAD_FAILED',
    `Jest: \`createTransformer\` of \`${path}\` threw: ${messageOf(cause)}`,
    { cause },
  )
}

function checked(loaded: unknown, path: string): JestTransformer {
  if (!hasFunction(loaded, 'process') && !hasFunction(loaded, 'processAsync')) {
    throw invalidTransformer(path)
  }
  return loaded as JestTransformer
}

function hasFactory(loaded: unknown): loaded is { createTransformer(config: unknown): unknown } {
  return hasFunction(loaded, 'createTransformer')
}

/** A loaded transformer, and whether loading it again needs the asynchronous loader. */
export interface LoadedRule {
  readonly transformer: JestTransformer
  /** The factory returned a promise, or the module is an ES module file: `loadRuleSync` can't serve it. */
  readonly needsAsync: boolean
}

/**
 * Imports the rule's transformer and creates it; the factory may be async. Also says whether a
 * synchronous load of the same rule would fail.
 */
export async function loadRuleDetailed(rule: Rule): Promise<LoadedRule> {
  const path = locationOf(rule.transformer.module)
  const url = rule.transformer.module.startsWith('file:')
    ? rule.transformer.module
    : pathToFileURL(rule.transformer.module).href
  let namespace: Record<string, unknown>
  try {
    namespace = await import(url)
  } catch (cause) {
    throw new TransformError(
      'TRANSFORM_TRANSFORMER_LOAD_FAILED',
      `Jest: could not load the transformer \`${path}\`: ${messageOf(cause)}`,
      { cause },
    )
  }
  let loaded = unwrap(namespace)
  if (loaded === null || loaded === undefined) throw invalidTransformer(path)
  let needsAsync = /\.m[jt]s$/.test(path)
  if (hasFactory(loaded)) {
    try {
      const made: unknown = loaded.createTransformer(rule.options)
      if (isRecord(made) && typeof made.then === 'function') needsAsync = true
      loaded = await made
    } catch (cause) {
      throw factoryFailed(path, cause)
    }
  }
  return { transformer: checked(loaded, path), needsAsync }
}

/**
 * The same, synchronously, through `require`: for a transformer known to be CommonJS with a
 * synchronous factory. A factory that returns a promise is a load failure here.
 */
export function loadRuleSync(rule: Rule): JestTransformer {
  const path = locationOf(rule.transformer.module)
  let required: unknown
  try {
    required = createRequire(path)(path)
  } catch (cause) {
    throw new TransformError(
      'TRANSFORM_TRANSFORMER_LOAD_FAILED',
      `Jest: could not load the transformer \`${path}\`: ${messageOf(cause)}`,
      { cause },
    )
  }
  const namespace =
    isRecord(required) && required.__esModule === true ? required : { default: required }
  let loaded = unwrap(namespace)
  if (loaded === null || loaded === undefined) throw invalidTransformer(path)
  if (hasFactory(loaded)) {
    try {
      loaded = loaded.createTransformer(rule.options)
    } catch (cause) {
      throw factoryFailed(path, cause)
    }
    if (isRecord(loaded) && typeof loaded.then === 'function') {
      throw factoryFailed(
        path,
        new Error('it returned a promise, and the transformer is loaded synchronously'),
      )
    }
  }
  return checked(loaded, path)
}
