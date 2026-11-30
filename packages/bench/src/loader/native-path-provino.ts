#!/usr/bin/env node
// The Provino subject of `bench:loader native-path`: one fresh process that loads the corpus's test
// files through the loader engine at tier `none`, one file registry per file as a worker does, and
// prints each `import`'s time. Usage: native-path-provino.ts <root> <files> <cache dir>
import { join } from 'node:path'
import { createLoader } from '@provino/loader'
import { nativeModulePolicy, neutralPolicy } from '@provino/policy'
import { createResolver } from '@provino/resolver'
import { createPipeline } from '@provino/transform'
import { testPaths } from './native-path.ts'

const [root = '', filesText = '0', cacheDir = ''] = process.argv.slice(2)
const files = testPaths(Number(filesText)).map((path) => join(root, path))

const loader = createLoader({
  root,
  engine: 'runner',
  // The transform cache and the V8 code cache of the wrapper scripts, in one directory as a run's
  // worker has them (`transformCacheDir`).
  graphCache: cacheDir,
  lockfileHash: null,
  codeCache: cacheDir,
  resolver: createResolver({
    root,
    mappers: [],
    extensions: ['.ts', '.js', '.mjs', '.cjs', '.json'],
    tsconfig: false,
  }),
  transformer: createPipeline({
    root,
    typescript: 'oxc',
    tsconfig: false,
    // No hoist pass: the corpus has no mocks, and the native hoister's prefilter would skip every file
    // (none names a mock module), so it would cost a scan the Node subjects don't have either way.
    hoist: null,
    runnerForm: true,
    cache: { dir: cacheDir },
  }),
  policy: { ...neutralPolicy.module, ...nativeModulePolicy },
})

interface TestModule {
  readonly value: number
}

const loadMs: number[] = []
let checksum = 0
const start = performance.now()
for (const file of files) {
  const registry = loader.createFileRegistry(file, { tier: 'none' })
  const began = performance.now()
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
