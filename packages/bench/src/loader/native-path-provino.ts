#!/usr/bin/env node
// The Provino subject of `bench:loader native-path`: one fresh process that loads the corpus's test
// files as a `provino run` worker of a native project does: `createProjectLoader` over the config
// that project resolves to (`resolveNeutralProject`'s `loader` slice), a file registry per file at
// tier `none`, V8's code cache on and Node's compile cache on, and prints each `import`'s time.
// Usage: native-path-provino.ts <root> <files> <cache dir>
import { enableCompileCache } from 'node:module'
import { join } from 'node:path'
import type { SerializedLoaderConfig } from '@provino/types'
import { testPaths } from './native-path-corpus.ts'

const [root = '', filesText = '0', cacheDir = ''] = process.argv.slice(2)

// First, as the bin's `NODE_COMPILE_CACHE` is on before a worker loads anything: the loader's own
// modules and the corpus's externals (zod, date-fns, loaded natively by Node) are served from it.
const status = enableCompileCache(join(cacheDir, 'compile'))
if (status.directory === undefined) throw new Error(`compile cache not enabled: ${status.message}`)

const { createProjectLoader } = await import('@provino/loader')
const { nativeHoistPolicy, nativeModulePolicy, neutralPolicy } = await import('@provino/policy')

const files = testPaths(Number(filesText)).map((path) => join(root, path))

// What a native project resolves to (`packages/config/src/resolve.ts`, the `loader` key; the hoist
// is `NATIVE_RUNTIME`'s): the extensions are its `LOADER_EXTENSIONS`, the conditions the node
// environment's.
const config: SerializedLoaderConfig = {
  hoist: nativeHoistPolicy('provino'),
  moduleScope: [],
  scopeModules: ['provino'],
  extensions: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx', '.json'],
  conditions: ['node'],
  tsconfig: false,
  mappers: [],
  typescript: 'oxc',
  cacheDir,
}

const loader = await createProjectLoader(
  root,
  config,
  { ...neutralPolicy.module, ...nativeModulePolicy },
  { codeCache: 'on' },
)

interface TestModule {
  readonly value: number
}

const loadMs: number[] = []
let checksum = 0
const start = performance.now()
for (const file of files) {
  // A worker pays the registry per file too, so it is inside the timed span, hoist scan included.
  const began = performance.now()
  const registry = loader.createFileRegistry(file, { tier: 'none' })
  const loaded = await registry.import<TestModule>(file)
  loadMs.push(performance.now() - began)
  checksum += loaded.value
  registry[Symbol.dispose]()
}
const totalMs = performance.now() - start
loader[Symbol.dispose]()
process.stdout.write(
  `${JSON.stringify({ subject: 'provino', files: files.length, loadMs, totalMs, checksum })}\n`,
)
