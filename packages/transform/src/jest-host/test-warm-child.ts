// The child process of `warm-load.test.ts`: one transform of one file through a real Jest
// transformer with the transform cache on, recording every module URL Node loads (through
// `module.registerHooks`, which Node has had since 22.15.0) and how many transformers the host
// loaded. Run as `node --conditions=provino-source test-warm-child.ts '<json>'`.
import { registerHooks } from 'node:module'

const urls: string[] = []
registerHooks({
  load(url, context, nextLoad) {
    urls.push(url)
    return nextLoad(url, context)
  },
})

interface Input {
  readonly root: string
  readonly file: string
  readonly source: string
  readonly module: string
  readonly options: Record<string, never>
  readonly cacheDir: string
  readonly config: Record<string, never>
}

const input: Input = JSON.parse(process.argv[2] ?? '{}')
const { createJestHost, createPipeline } = await import('../index.ts')
const stats = { loads: 0 }
const host = await createJestHost(
  {
    rules: [
      {
        pattern: '\\.tsx?$',
        transformer: { module: input.module, export: 'default' },
        options: input.options,
      },
    ],
    ignorePatterns: ['/node_modules/'],
    config: input.config,
    hoistedMarkers: [],
  },
  { cacheDir: input.cacheDir, stats },
)
const pipeline = createPipeline({
  root: input.root,
  typescript: 'oxc',
  tsconfig: false,
  hoist: null,
  cache: { dir: input.cacheDir },
  transformers: host,
})
const record = pipeline.transform({
  filename: input.file,
  source: input.source,
  role: 'test',
  consumer: 'require',
  instrument: false,
})
process.stdout.write(
  JSON.stringify({ urls, loads: stats.loads, fromCache: record.fromCache, code: record.code }),
)
