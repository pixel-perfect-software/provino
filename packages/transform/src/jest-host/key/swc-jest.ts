// @swc/jest's cache key, read from @swc/jest 0.2.39 `index.js`: `@swc/core`'s version, `@swc/jest`'s
// version and the computed options (L77-81); `.swcrc` at `process.cwd()` when the options are empty
// (L115-132); the Node major sets `jsc.target` when neither `env` nor `target` is set (L133-135,
// L154-164); `jsc.baseUrl` resolves against the working directory (L140-142); the coverage plugin
// (L165-177). `@jest/create-cache-key-function` 30.5.1 adds the source, the path relative to
// `rootDir`, `instrument` and `configString`, and `NODE_ENV` and `BABEL_ENV` read once at load
// (`build/index.js` L55-60, L89). `SWC_ENV` is swc's own default `envName` (`@swc/types` L337).
import { join, resolve } from 'node:path'
import type { TransformRequest } from '@provino/types'
import { stableJson } from '../../cache/fingerprint.ts'
import { createInputList, type Declined, declined, isDeclined, type KeyContext } from './context.ts'
import { asRecord, type KeyBase, type RecipeInput, type TransformerRecipe } from './recipe.ts'
import { createSwcrcDigest } from './swcrc.ts'

function hasPlugins(options: Readonly<Record<string, unknown>>): boolean {
  const experimental = asRecord(asRecord(options.jsc)?.experimental)
  return experimental !== null && experimental.plugins !== undefined
}

function base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined {
  const { rule, config, configString, pkg } = input
  const options = asRecord(rule.options) ?? {}
  // Plugins are wasm modules: what they read can't be listed from here.
  if (hasPlugins(options)) return declined('jsc.experimental.plugins is set')
  const core = ctx.packageNamed('@swc/core', pkg.dir)
  if (core === null) return declined('@swc/core cannot be found')
  const inputs = createInputList(ctx)
  inputs.value('transformer', input.modulePath)
  inputs.value('version', pkg.version)
  inputs.value('@swc/core', core.version)
  inputs.value('options', stableJson(rule.options))
  inputs.value('config', configString)
  inputs.value('rootDir', typeof config.rootDir === 'string' ? config.rootDir : ctx.cwd)
  inputs.value('cwd', ctx.cwd)
  inputs.value('node', ctx.nodeVersion)
  for (const name of ['NODE_ENV', 'BABEL_ENV', 'SWC_ENV']) inputs.env(name)
  inputs.file(join(ctx.cwd, '.swcrc'))
  const configFile = options.configFile
  if (typeof configFile === 'string') inputs.file(resolve(ctx.cwd, configFile))
  const swcrc = createSwcrcDigest(ctx)
  return {
    digest: inputs.digest(),
    inputs: inputs.inputs,
    fileParts(request: TransformRequest) {
      const chain = swcrc(resolve(request.filename, '..'), null)
      if (isDeclined(chain)) return chain
      return [request.filename, request.source, request.instrument ? 'instrument' : 'plain', chain]
    },
  }
}

export const swcJestRecipe: TransformerRecipe = {
  name: '@swc/jest',
  versions: [{ from: [0, 2, 39], below: [0, 3, 0] }],
  base,
}
