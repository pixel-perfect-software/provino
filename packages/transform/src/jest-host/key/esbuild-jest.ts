// esbuild-jest 0.5.0's output, read from its published build (`esbuild-jest.js`, `transformer.js`).
// It has no `getCacheKey`, so Jest keys it by content and config only. What it reads: the loader
// from the extension and `options.loaders`, `sourcemap` (L31-33), `format`, `target`, `jsxFactory` and
// `jsxFragment` (L54-67), all in the options, and the esbuild version (a peer dependency). When the
// content holds `"ock("` or `instrument` is on (L45-53) it runs a nested babel-jest 26 with
// `@babel/plugin-transform-modules-commonjs` (`transformer.js` L11-21), so Babel's discovery inputs
// apply to those files, which Jest's own key misses.
import { dirname } from 'node:path'
import type { TransformRequest } from '@provino/types'
import { stableJson } from '../../cache/fingerprint.ts'
import { createBabelFileKeyer, recordBabelBase } from './babel-config.ts'
import {
  createInputList,
  type Declined,
  declined,
  type InputList,
  isDeclined,
  type KeyContext,
} from './context.ts'
import { asRecord, type KeyBase, type RecipeInput, type TransformerRecipe } from './recipe.ts'

interface BabelPart {
  readonly digest: string
  readonly keyer: ReturnType<typeof createBabelFileKeyer>
}

function base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined {
  const { rule, config, configString, pkg } = input
  const rootDir = typeof config.rootDir === 'string' ? config.rootDir : ctx.cwd
  const esbuild = ctx.packageNamed('esbuild', pkg.dir) ?? ctx.packageNamed('esbuild', rootDir)
  if (esbuild === null) return declined('esbuild cannot be found')
  const inputs = createInputList(ctx)
  inputs.value('transformer', input.modulePath)
  inputs.value('version', pkg.version)
  inputs.value('esbuild', esbuild.version)
  inputs.value('options', stableJson(rule.options))
  inputs.value('config', configString)
  inputs.value('rootDir', rootDir)
  let babel: BabelPart | Declined | null = null
  function babelPart(): BabelPart | Declined {
    if (babel !== null) return babel
    const list: InputList = createInputList(ctx)
    const babelJest = ctx.packageNamed('babel-jest', pkg.dir)
    const core = ctx.packageNamed('@babel/core', dirname(pkg.dir))
    if (babelJest === null || core === null) {
      babel = declined('the nested babel-jest or @babel/core cannot be found')
      return babel
    }
    list.value('babel-jest', babelJest.version)
    list.value('@babel/core', core.version)
    const discovery = { options: asRecord(rule.options), root: rootDir }
    const failed = recordBabelBase(ctx, list, discovery)
    babel = failed ?? { digest: list.digest(), keyer: createBabelFileKeyer(ctx, discovery) }
    return babel
  }
  return {
    digest: inputs.digest(),
    inputs: inputs.inputs,
    fileParts(request: TransformRequest) {
      const parts = [request.filename, request.source, request.instrument ? 'instrument' : 'plain']
      if (request.source.includes('ock(') || request.instrument) {
        const part = babelPart()
        if (isDeclined(part)) return part
        const file = part.keyer(request.filename)
        if (isDeclined(file)) return file
        parts.push(part.digest, ...file)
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
