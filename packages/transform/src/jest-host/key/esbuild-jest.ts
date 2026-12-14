// esbuild-jest 0.5.0's output, read from its published build (`esbuild-jest.js`, `transformer.js`).
// It has no `getCacheKey`, so Jest keys it by content and config only. What it reads: the loader
// from the extension and `options.loaders`, `sourcemap` (L31-33), `format`, `target`, `jsxFactory` and
// `jsxFragment` (L54-67), all in the options, and the esbuild version (a peer dependency). When the
// content holds `"ock("` or `instrument` is on (L45-53) it runs a nested babel-jest 26 with
// `@babel/plugin-transform-modules-commonjs` (`transformer.js` L11-21), so Babel's discovery inputs
// apply to those files, which Jest's own key misses.
import type { TransformRequest } from '@provino/types'
import { stableJson } from '../../cache/fingerprint.ts'
import { babelDiscovery, createBabelFileKeyer, recordBabelBase } from './babel-config.ts'
import {
  createInputList,
  type Declined,
  declined,
  envParts,
  type InputList,
  isDeclined,
  type KeyContext,
} from './context.ts'
import {
  asRecord,
  configCwd,
  type KeyBase,
  type RecipeInput,
  recordTransformer,
  type TransformerRecipe,
} from './recipe.ts'

interface BabelPart {
  readonly digest: string
  readonly envNames: readonly string[]
  readonly keyer: ReturnType<typeof createBabelFileKeyer>
}

function base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined {
  const { rule, config, configString, pkg } = input
  const rootDir = typeof config.rootDir === 'string' ? config.rootDir : ctx.cwd
  const esbuild = ctx.packageNamed('esbuild', pkg.dir) ?? ctx.packageNamed('esbuild', rootDir)
  if (esbuild === null) return declined('esbuild cannot be found')
  const inputs = createInputList(ctx)
  recordTransformer(inputs, input, ctx)
  inputs.value('esbuild', esbuild.version)
  inputs.value('options', stableJson(rule.options))
  inputs.value('config', configString)
  inputs.value('rootDir', rootDir)
  let babel: BabelPart | Declined | null = null
  function babelPart(): BabelPart | Declined {
    if (babel !== null) return babel
    const list: InputList = createInputList(ctx)
    const babelJest = ctx.packageNamed('babel-jest', pkg.dir)
    if (babelJest === null) {
      babel = declined('the nested babel-jest cannot be found')
      return babel
    }
    // The nested babel-jest's own dependencies, found from where it is; the modules transform is
    // the one esbuild-jest names itself (`transformer.js` L11-21).
    const core = ctx.packageNamed('@babel/core', babelJest.dir)
    list.value('babel-jest', babelJest.version)
    if (core === null) {
      babel = declined('the nested @babel/core cannot be found')
      return babel
    }
    list.value('@babel/core', core.version)
    for (const [name, from] of [
      ['babel-preset-jest', babelJest.dir],
      ['babel-plugin-istanbul', babelJest.dir],
      ['@babel/plugin-transform-modules-commonjs', pkg.dir],
    ] as const) {
      const found = ctx.packageNamed(name, from)
      if (found === null) {
        babel = declined(`${name} cannot be found`)
        return babel
      }
      list.value(name, found.version)
    }
    const discovery = babelDiscovery(ctx, asRecord(rule.options), {
      rootDir,
      cwd: configCwd(config, ctx),
    })
    const failed = recordBabelBase(ctx, list, discovery, core)
    babel = failed ?? {
      digest: list.digest(),
      envNames: list.envNames,
      keyer: createBabelFileKeyer(ctx, discovery),
    }
    return babel
  }
  return {
    digest: inputs.digest(),
    inputs: inputs.inputs,
    envNames: inputs.envNames,
    fileParts(request: TransformRequest) {
      const parts = [request.filename, request.source, request.instrument ? 'instrument' : 'plain']
      if (request.source.includes('ock(') || request.instrument) {
        const part = babelPart()
        if (isDeclined(part)) return part
        const file = part.keyer(request.filename)
        if (isDeclined(file)) return file
        parts.push(part.digest, ...envParts(ctx, part.envNames), ...file)
      }
      return parts
    },
  }
}

export const esbuildJestRecipe: TransformerRecipe = {
  name: 'esbuild-jest',
  versions: [{ from: [0, 5, 0], below: [0, 5, 1] }],
  base,
}
