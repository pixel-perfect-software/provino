// ts-jest's cache key, read from ts-jest 29.4's source (the corpus copies 29.4.6 and 29.4.12 differ
// from 29.4.15 only where the package version covers it). `getCacheKey` is
// `legacy/ts-jest-transformer.js` L251-268; the config-set's `cacheSuffix` is
// `legacy/config/config-set.js` L400-414. Each input below names where it is read.
import { join } from 'node:path'
import type { TransformRequest } from '@provino/types'
import { stableJson } from '../../cache/fingerprint.ts'
import { createBabelFileKeyer, recordBabelBase } from './babel-config.ts'
import { createInputList, type Declined, declined, isDeclined, type KeyContext } from './context.ts'
import { createImportGraph } from './import-graph.ts'
import { resolveLocalFile, scanJsConfig } from './js-config-scan.ts'
import {
  asRecord,
  fromRootDir,
  type KeyBase,
  packageNameOf,
  type RecipeInput,
  type TransformerRecipe,
} from './recipe.ts'
import { findTsconfig, readTsconfig, type TsconfigInfo } from './tsconfig-chain.ts'

// L68: `.ts-jest-digest` sits at the package root.
const DIGEST_FILE = '.ts-jest-digest'

function isTypeOnlyOrExternal(filename: string): boolean {
  return filename.endsWith('.d.ts') || filename.split(/[\\/]/).includes('node_modules')
}

function astTransformerEntries(value: unknown): string[] {
  const groups = asRecord(value)
  if (groups === null) return []
  const out: string[] = []
  for (const group of Object.values(groups)) {
    if (!Array.isArray(group)) continue
    for (const entry of group) {
      if (typeof entry === 'string') out.push(entry)
      else {
        const path = asRecord(entry)?.path
        if (typeof path === 'string') out.push(path)
      }
    }
  }
  return out.sort()
}

function base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined {
  const { rule, config, pkg } = input
  const rootDir = typeof config.rootDir === 'string' ? config.rootDir : ctx.cwd
  // L81-97: the transformer's options are merged over `globals['ts-jest']`.
  const globalOptions = asRecord(asRecord(config.globals)?.['ts-jest']) ?? {}
  const options = { ...globalOptions, ...(asRecord(rule.options) ?? {}) }
  const inputs = createInputList(ctx)
  inputs.value('transformer', input.modulePath)
  inputs.value('version', pkg.version)
  inputs.value('options', stableJson(rule.options))
  // L99-103: the project config without `cacheDirectory`, and `cacheSuffix`.
  inputs.value(
    'config',
    stableJson(
      Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'cacheDirectory')),
    ),
  )
  inputs.value('rootDir', rootDir)
  inputs.file(join(pkg.dir, DIGEST_FILE))

  // L203: the compiler module, `typescript` unless the `compiler` option names another.
  const compilerSpecifier = typeof options.compiler === 'string' ? options.compiler : 'typescript'
  const compiler =
    ctx.packageNamed(packageNameOf(compilerSpecifier), pkg.dir) ??
    ctx.packageNamed(packageNameOf(compilerSpecifier), rootDir)
  if (compiler === null) return declined(`the compiler ${compilerSpecifier} cannot be found`)
  inputs.value('compiler', `${compilerSpecifier}@${compiler.version}`)

  // L509-533 and L588-602: the `tsconfig` option (a path, an inline object or `false`), else the
  // nearest `tsconfig.json` from `rootDir`.
  let tsconfig: TsconfigInfo | null = null
  const tsconfigOption = options.tsconfig
  if (tsconfigOption === false) inputs.value('tsconfig', 'false')
  else if (typeof tsconfigOption === 'object' && tsconfigOption !== null) {
    if ('extends' in tsconfigOption) return declined('an inline tsconfig with extends')
    inputs.value('tsconfig', stableJson(tsconfigOption))
    tsconfig = {
      path: '<inline>',
      compilerOptions: asRecord(Reflect.get(tsconfigOption, 'compilerOptions')) ?? {},
      pathsBase: rootDir,
      baseUrl: null,
    }
  } else {
    const path =
      typeof tsconfigOption === 'string'
        ? fromRootDir(tsconfigOption, rootDir)
        : findTsconfig(ctx, rootDir, inputs)
    if (path === null) inputs.value('tsconfig', 'none')
    else {
      const read = readTsconfig(ctx, path, inputs)
      if (isDeclined(read)) return read
      tsconfig = read
    }
  }

  // L216-228: `isolatedModules` is the option, else the tsconfig's after `extends`.
  const isolatedModules =
    typeof options.isolatedModules === 'boolean'
      ? options.isolatedModules
      : tsconfig?.compilerOptions.isolatedModules === true

  // L250-285 and the transformer's L127-139: `babelConfig` makes babel-jest run after TypeScript, so
  // Babel's own inputs apply (a path is a config file, `true` the discovered config).
  let babelFileKeys: ReturnType<typeof createBabelFileKeyer> | null = null
  const babelConfig = options.babelConfig
  if (babelConfig !== undefined && babelConfig !== false && babelConfig !== null) {
    const babelJest =
      ctx.packageNamed('babel-jest', pkg.dir) ?? ctx.packageNamed('babel-jest', rootDir)
    if (babelJest === null) return declined('babelConfig is set and babel-jest cannot be found')
    inputs.value('babel-jest', babelJest.version)
    const core = ctx.packageNamed('@babel/core', babelJest.dir)
    if (core === null) return declined('@babel/core cannot be found')
    inputs.value('@babel/core', core.version)
    const discovery = { options: asRecord(babelConfig), root: rootDir }
    const failed = recordBabelBase(ctx, inputs, discovery)
    if (failed !== null) return failed
    if (typeof babelConfig === 'string') {
      const path = fromRootDir(babelConfig, rootDir)
      const scanned = /\.[cm]?[jt]s$/.test(path) ? scanJsConfig(ctx, path, inputs) : null
      if (scanned !== null) return scanned
      if (scanned === null && !/\.[cm]?[jt]s$/.test(path) && inputs.file(path) === null) {
        return declined(`the babelConfig file ${path} cannot be read`)
      }
    }
    babelFileKeys = createBabelFileKeyer(ctx, discovery)
  }

  // L334-387: each AST transformer's file (name and version at L351-352).
  for (const entry of astTransformerEntries(options.astTransformers)) {
    const local = entry.startsWith('.') || entry.startsWith('<rootDir>') || entry.startsWith('/')
    if (local) {
      const found = resolveLocalFile(ctx, fromRootDir(entry, rootDir))
      if (found === null) return declined(`the AST transformer ${entry} cannot be found`)
      const failed = scanJsConfig(ctx, found, inputs)
      if (failed !== null) return failed
    } else {
      const named = ctx.packageNamed(packageNameOf(entry), rootDir)
      if (named === null) return declined(`the AST transformer ${entry} cannot be found`)
      inputs.value(`ast:${entry}`, named.version)
    }
  }

  // Transformer L226-242: `TS_JEST_HOOKS` names a file ts-jest runs. `TS_JEST_LOG` and
  // `TS_JEST_DEBUG` only turn logging on (`utils/logger.js`), so they are not inputs.
  const hooks = inputs.env('TS_JEST_HOOKS')
  if (hooks !== undefined && hooks !== '') {
    const found = resolveLocalFile(ctx, fromRootDir(hooks, rootDir))
    if (found === null) return declined(`TS_JEST_HOOKS names ${hooks}, which cannot be found`)
    const failed = scanJsConfig(ctx, found, inputs)
    if (failed !== null) return failed
  }

  // Transformer L269-288: when it type-checks, the closure of imports joins the key. It is off with
  // `isolatedModules`, and when Jest's own `cache` is off ts-jest doesn't add it either.
  const graph =
    isolatedModules || config.cache === false
      ? null
      : createImportGraph({ ctx, store: input.importStore, tsconfig })

  return {
    digest: inputs.digest(),
    inputs: inputs.inputs,
    fileParts(request: TransformRequest) {
      const parts = [
        request.filename,
        request.source,
        request.instrument ? 'instrument' : 'plain',
        'static-esm:false',
      ]
      if (babelFileKeys !== null) {
        const babel = babelFileKeys(request.filename)
        if (isDeclined(babel)) return babel
        parts.push(...babel)
      }
      if (graph !== null && !isTypeOnlyOrExternal(request.filename)) {
        const closure = graph.digest(request.filename)
        if (isDeclined(closure)) return closure
        parts.push(closure)
      }
      return parts
    },
  }
}

export const tsJestRecipe: TransformerRecipe = {
  name: 'ts-jest',
  versions: [{ from: [29, 4, 0], below: [29, 5, 0] }],
  // The constructor sets `process.env.TS_JEST = '1'` (transformer L50), replayed at host creation.
  loadEffects: { env: { TS_JEST: '1' } },
  base,
}
