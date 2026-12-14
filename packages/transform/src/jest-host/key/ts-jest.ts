// ts-jest's cache key, read from ts-jest 29.4's source (the corpus copies 29.4.6 and 29.4.12 differ
// from 29.4.15 only where the package version covers it). `getCacheKey` is
// `legacy/ts-jest-transformer.js` L251-268; the config-set's `cacheSuffix` is
// `legacy/config/config-set.js` L400-414. Each input below names where it is read.
import { isAbsolute, join, resolve } from 'node:path'
import type { TransformRequest } from '@provino/types'
import { stableJson } from '../../cache/fingerprint.ts'
import { babelDiscovery, createBabelFileKeyer, recordBabelBase } from './babel-config.ts'
import { createInputList, type Declined, declined, isDeclined, type KeyContext } from './context.ts'
import { createImportGraph } from './import-graph.ts'
import { resolveLocalFile, scanJsConfig } from './js-config-scan.ts'
import { parseLenientJson } from './jsonc.ts'
import {
  asRecord,
  configCwd,
  fromConfigCwd,
  type KeyBase,
  packageNameOf,
  type RecipeInput,
  recordTransformer,
  type TransformerRecipe,
} from './recipe.ts'
import {
  emptyTsconfig,
  findTsconfig,
  mergeInlineOptions,
  readTsconfig,
  type TsconfigInfo,
} from './tsconfig-chain.ts'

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
  // L198-199: `cwd` is Jest's, `rootDir` is the project's else `cwd`.
  const cwd = configCwd(config, ctx)
  const rootDir = typeof config.rootDir === 'string' ? config.rootDir : cwd
  // L81-97: the transformer's options are merged over `globals['ts-jest']`.
  const globalOptions = asRecord(asRecord(config.globals)?.['ts-jest']) ?? {}
  const options = { ...globalOptions, ...(asRecord(rule.options) ?? {}) }
  const inputs = createInputList(ctx)
  recordTransformer(inputs, input, ctx)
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

  // L320-322 and L509-533: a `tsconfig` path names the config; anything else (an inline object of
  // compiler options, `false`, nothing) finds the nearest `tsconfig.json` from `rootDir`. An inline
  // object is then merged over that config's compiler options (L528-531).
  const tsconfigOption = options.tsconfig
  const tsconfigPath =
    typeof tsconfigOption === 'string'
      ? fromConfigCwd(tsconfigOption, rootDir, cwd)
      : findTsconfig(ctx, rootDir, inputs)
  let tsconfig: TsconfigInfo
  if (tsconfigPath === null) {
    inputs.value('tsconfig', 'none')
    tsconfig = emptyTsconfig(rootDir)
  } else {
    const read = readTsconfig(ctx, tsconfigPath, inputs)
    if (isDeclined(read)) return read
    tsconfig = read
  }
  const inline = typeof tsconfigOption === 'object' ? asRecord(tsconfigOption) : null
  if (inline !== null) {
    if ('extends' in inline) return declined('an inline tsconfig with extends')
    inputs.value('tsconfig', stableJson(tsconfigOption))
    tsconfig = mergeInlineOptions(tsconfig, inline)
  }

  // L216-228: `isolatedModules` is the option, else the tsconfig's after `extends`.
  const isolatedModules =
    typeof options.isolatedModules === 'boolean'
      ? options.isolatedModules
      : tsconfig.compilerOptions.isolatedModules === true

  // L250-285 and the transformer's L127-139: `babelConfig` makes babel-jest run after TypeScript, so
  // Babel's own inputs apply. A path (`<rootDir>` or from `cwd`) is a JSON5 file of Babel options, or
  // a `.js`/`.cjs` module exporting them; an object is the options; `true` is none.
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
    let babelOptions = asRecord(babelConfig)
    let scriptConfig: string | null = null
    if (typeof babelConfig === 'string') {
      const path = fromConfigCwd(babelConfig, rootDir, cwd)
      const text = inputs.file(path)
      if (text === null) return declined(`the babelConfig file ${path} cannot be read`)
      if (/\.c?js$/.test(path)) scriptConfig = path
      else {
        const parsed = parseLenientJson(text)
        if (asRecord(parsed) === null)
          return declined(`the babelConfig file ${path} cannot be parsed`)
        babelOptions = asRecord(parsed)
      }
    }
    const discovery = babelDiscovery(ctx, babelOptions, { rootDir, cwd })
    const failed = recordBabelBase(ctx, inputs, discovery, core)
    if (failed !== null) return failed
    if (scriptConfig !== null) {
      const scanned = scanJsConfig(ctx, scriptConfig, inputs)
      if (scanned !== null) return scanned
    }
    babelFileKeys = createBabelFileKeyer(ctx, discovery)
  }

  // L334-387: each AST transformer's file (name and version at L351-352).
  for (const entry of astTransformerEntries(options.astTransformers)) {
    const local = entry.startsWith('.') || entry.startsWith('<rootDir>') || isAbsolute(entry)
    if (local) {
      const found = resolveLocalFile(ctx, fromConfigCwd(entry, rootDir, cwd))
      if (found === null) return declined(`the AST transformer ${entry} cannot be found`)
      const failed = scanJsConfig(ctx, found, inputs)
      if (failed !== null) return failed
    } else {
      const named = ctx.packageNamed(packageNameOf(entry), rootDir)
      if (named === null) return declined(`the AST transformer ${entry} cannot be found`)
      inputs.value(`ast:${entry}`, named.version)
    }
  }

  // Transformer L226-242: `TS_JEST_HOOKS` names a file ts-jest runs, resolved from `cwd`. It is read
  // when each key is made. `TS_JEST_LOG` and `TS_JEST_DEBUG` only turn logging on
  // (`utils/logger.js`), so they are not inputs.
  const hookDigests = new Map<string, string | Declined>()
  function hooksPart(): string | Declined {
    const hooks = ctx.env.TS_JEST_HOOKS
    if (hooks === undefined || hooks === '') return '-'
    const known = hookDigests.get(hooks)
    if (known !== undefined) return known
    const found = resolveLocalFile(ctx, resolve(cwd, hooks))
    let result: string | Declined
    if (found === null) result = declined(`TS_JEST_HOOKS names ${hooks}, which cannot be found`)
    else {
      const list = createInputList(ctx)
      const failed = scanJsConfig(ctx, found, list)
      result = failed ?? list.digest()
    }
    hookDigests.set(hooks, result)
    return result
  }
  inputs.env('TS_JEST_HOOKS')

  // Transformer L269-288: when it type-checks, the closure of imports joins the key. It is off with
  // `isolatedModules`, and when Jest's own `cache` is off ts-jest doesn't add it either.
  const graph =
    isolatedModules || config.cache === false
      ? null
      : createImportGraph({ ctx, store: input.importStore, tsconfig })

  return {
    digest: inputs.digest(),
    inputs: inputs.inputs,
    envNames: inputs.envNames,
    fileParts(request: TransformRequest) {
      const hooks = hooksPart()
      if (isDeclined(hooks)) return hooks
      const parts = [
        hooks,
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
  // 29.4.15 is the newest release whose source was read.
  versions: [{ from: [29, 4, 0], below: [29, 4, 16] }],
  // The constructor sets `process.env.TS_JEST = '1'` (transformer L50), replayed at host creation.
  loadEffects: { env: { TS_JEST: '1' } },
  base,
}
