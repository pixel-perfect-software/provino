// babel-jest's cache key, read from babel-jest 30.5.2 `build/index.js` (29.7.0 hashes the same
// inputs, L144-162). `THIS_FILE` (L143), `babel-preset-jest` and `babel-plugin-istanbul`
// (L144-145, L151-167) are covered by the package versions. The key itself (L168-176) hashes the
// loaded Babel options, the source, the path relative to `rootDir`, `configString`, the config and
// babelrc paths, `instrument`, `NODE_ENV`, `BABEL_ENV` and `process.version`; the options are loaded
// with `loadPartialConfig` (L241-248) from `cwd = config.cwd`, `root = config.rootDir` (L219-238), so
// `babel-config.ts` lists what that discovery reads.
import type { TransformRequest } from '@provino/types'
import { stableJson } from '../../cache/fingerprint.ts'
import { babelDiscovery, createBabelFileKeyer, recordBabelBase } from './babel-config.ts'
import { createInputList, type Declined, declined, isDeclined, type KeyContext } from './context.ts'
import {
  asRecord,
  configCwd,
  type KeyBase,
  type RecipeInput,
  recordTransformer,
  type TransformerRecipe,
} from './recipe.ts'

function base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined {
  const { rule, config, configString, pkg } = input
  const rootDir = typeof config.rootDir === 'string' ? config.rootDir : ctx.cwd
  const options = asRecord(rule.options)
  const inputs = createInputList(ctx)
  recordTransformer(inputs, input, ctx)
  inputs.value('options', stableJson(rule.options))
  inputs.value('config', configString)
  inputs.value('rootDir', rootDir)
  const cwd = configCwd(config, ctx)
  inputs.value('cwd', cwd)
  inputs.value('node', ctx.nodeVersion)
  for (const dependency of ['@babel/core', 'babel-preset-jest', 'babel-plugin-istanbul']) {
    const found = ctx.packageNamed(dependency, pkg.dir)
    if (found === null) return declined(`${dependency} cannot be found`)
    inputs.value(dependency, found.version)
  }
  const core = ctx.packageNamed('@babel/core', pkg.dir)
  if (core === null) return declined('@babel/core cannot be found')
  const discovery = babelDiscovery(ctx, options, { rootDir, cwd })
  const failed = recordBabelBase(ctx, inputs, discovery, core)
  if (failed !== null) return failed
  const babelFileKeys = createBabelFileKeyer(ctx, discovery)
  return {
    digest: inputs.digest(),
    inputs: inputs.inputs,
    envNames: inputs.envNames,
    fileParts(request: TransformRequest) {
      const babel = babelFileKeys(request.filename)
      if (isDeclined(babel)) return babel
      return [
        request.filename,
        request.source,
        request.instrument ? 'instrument' : 'plain',
        ...babel,
      ]
    },
  }
}

export const babelJestRecipe: TransformerRecipe = {
  name: 'babel-jest',
  versions: [
    { from: [29, 7, 0], below: [29, 8, 0] },
    { from: [30, 5, 0], below: [30, 5, 3] },
  ],
  base,
}
