// babel-jest's cache key, read from babel-jest 30.5.2 `build/index.js` (29.7.0 hashes the same
// inputs, L144-162). `THIS_FILE` (L143), `babel-preset-jest` and `babel-plugin-istanbul`
// (L144-145, L151-167) are covered by the package versions. The key itself (L168-176) hashes the
// loaded Babel options, the source, the path relative to `rootDir`, `configString`, the config and
// babelrc paths, `instrument`, `NODE_ENV`, `BABEL_ENV` and `process.version`; the options are loaded
// with `loadPartialConfig` (L241-248) from `cwd = config.cwd`, `root = config.rootDir` (L219-238), so
// `babel-config.ts` lists what that discovery reads.
import type { TransformRequest } from '@provino/types'
import { babelDiscovery, createBabelFileKeyer, recordBabelBase } from './babel-config.ts'
import { type Declined, declined, isDeclined, type KeyContext } from './context.ts'
import {
  asRecord,
  configCwd,
  fileHead,
  type KeyBase,
  type RecipeInput,
  rootDirOf,
  startInputs,
  type TransformerRecipe,
} from './recipe.ts'

function base(input: RecipeInput, ctx: KeyContext): KeyBase | Declined {
  const { rule, config, pkg } = input
  const rootDir = rootDirOf(config, ctx.cwd)
  const options = asRecord(rule.options)
  const inputs = startInputs(input, ctx, rootDir)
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
      return [...fileHead(request), ...babel]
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
  // @babel/core 7.29.7, `lib/errors/rewrite-stack-trace.js` L60-91 (`setupPrepareStackTrace`, run at
  // the first `beginHiddenCallStack` call, i.e. the first transform): it keeps the formatter that
  // was there (L63-64) and returns `prepareStackTrace(err, newTrace)` (L89), where `newTrace` drops
  // only the frames between Babel's own START_HIDING and STOP_HIDING markers (L71-87); an error
  // with no marker is passed on whole (L81-83). So an error thrown in a test, which crosses no
  // Babel frame, formats as it did before the write.
  transformWrites: {
    reason:
      "@babel/core's rewrite-stack-trace wraps the formatter that was there and drops only its own frames",
  },
}
