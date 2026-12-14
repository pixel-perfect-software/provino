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
import {
  createInputList,
  type Declined,
  declined,
  envParts,
  isDeclined,
  type KeyContext,
} from './context.ts'
import {
  asRecord,
  type KeyBase,
  type RecipeInput,
  recordTransformer,
  type TransformerRecipe,
} from './recipe.ts'
import { createSwcrcChain, inspectSwcFile, inspectSwcOptions } from './swcrc.ts'

function base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined {
  const { rule, config, configString, pkg } = input
  const options = asRecord(rule.options) ?? {}
  const core = ctx.packageNamed('@swc/core', pkg.dir)
  if (core === null) return declined('@swc/core cannot be found')
  const inputs = createInputList(ctx)
  recordTransformer(inputs, input, ctx)
  inputs.value('@swc/core', core.version)
  inputs.value('options', stableJson(rule.options))
  inputs.value('config', configString)
  inputs.value('rootDir', typeof config.rootDir === 'string' ? config.rootDir : ctx.cwd)
  inputs.value('cwd', ctx.cwd)
  inputs.value('node', ctx.nodeVersion)
  for (const name of ['NODE_ENV', 'BABEL_ENV', 'SWC_ENV']) inputs.env(name)
  // The options in force: the rule's, or `.swcrc` at the working directory when they are empty.
  // Plugins are wasm modules and `jsc.paths` reads files: what they read can't be listed from here.
  const cwdSwcrc = join(ctx.cwd, '.swcrc')
  const swcrcText = inputs.file(cwdSwcrc)
  const own = inspectSwcOptions(options, 'the options')
  if (isDeclined(own)) return own
  const fromRc = Object.keys(options).length === 0 ? inspectSwcFile(cwdSwcrc, swcrcText) : null
  if (fromRc !== null && isDeclined(fromRc)) return fromRc
  const configFile = options.configFile
  let configFileFacts: ReturnType<typeof inspectSwcFile> = null
  if (typeof configFile === 'string') {
    const path = resolve(ctx.cwd, configFile)
    configFileFacts = inspectSwcFile(path, inputs.file(path))
    if (configFileFacts !== null && isDeclined(configFileFacts)) return configFileFacts
  }
  const facts = [own, fromRc, configFileFacts].filter((entry) => entry !== null)
  for (const entry of facts) {
    if (isDeclined(entry)) return entry
    for (const name of entry.envNames) inputs.env(name)
  }
  const customCoverage = facts.some((entry) => !isDeclined(entry) && entry.customCoverage)
  const swcrc = createSwcrcChain(ctx)
  return {
    digest: inputs.digest(),
    inputs: inputs.inputs,
    envNames: inputs.envNames,
    fileParts(request: TransformRequest) {
      // swc's own coverage instrumentation runs in the wasm plugin host, which a key can't read.
      if (request.instrument && customCoverage) {
        return declined('experimental.customCoverageInstrumentation is enabled')
      }
      const chain = swcrc(resolve(request.filename, '..'))
      if (isDeclined(chain)) return chain
      return [
        request.filename,
        request.source,
        request.instrument ? 'instrument' : 'plain',
        chain.digest,
        ...envParts(ctx, chain.envNames),
      ]
    },
  }
}

export const swcJestRecipe: TransformerRecipe = {
  name: '@swc/jest',
  // 0.2.39 is the only release whose source was read.
  versions: [{ from: [0, 2, 39], below: [0, 2, 40] }],
  base,
}
