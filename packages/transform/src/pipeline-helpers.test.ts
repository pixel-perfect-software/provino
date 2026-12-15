// Oxc imports the helpers a legacy decorator needs from a package no install holds. The pipeline
// puts them in the file, on every Oxc file and not only a ts-jest stand-in's, so the output runs.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'provino'
import { toModuleRunner } from './module-runner.ts'
import { createPipeline } from './pipeline.ts'

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<void>

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function project(compilerOptions: object): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-helpers-')))
  roots.push(root)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions }))
  return root
}

async function run(code: string): Promise<Record<string, unknown>> {
  const exports: Record<string, unknown> = {}
  const body = new AsyncFunction(
    '__vite_ssr_import__',
    '__vite_ssr_dynamic_import__',
    '__vite_ssr_exports__',
    '__vite_ssr_exportAll__',
    '__vite_ssr_import_meta__',
    code,
  )
  const refuse = async (specifier: string): Promise<never> => {
    throw new Error(`unexpected import of ${specifier}`)
  }
  await body(refuse, refuse, exports, () => {}, {})
  return exports
}

describe('decorator helpers through the pipeline', () => {
  it('runs a legacy-decorated class with no helper package installed', async () => {
    const root = project({ experimentalDecorators: true })
    const pipeline = createPipeline({
      root,
      typescript: 'oxc',
      tsconfig: 'auto',
      hoist: null,
      cache: false,
    })
    const filename = join(root, 'decorated.ts')
    const record = pipeline.transform({
      filename,
      source:
        'const log: string[] = []\n' +
        'function mark(target: Function) { log.push(target.name) }\n' +
        '@mark class Box { value = 1 }\n' +
        'export { Box, log }\n',
      role: 'source',
      consumer: 'import',
      instrument: false,
    })
    expect(record.code).not.toContain('@oxc-project/runtime')
    const exports = await run(toModuleRunner(filename, record).code)
    expect(exports.log).toEqual(['Box'])
  })
})
