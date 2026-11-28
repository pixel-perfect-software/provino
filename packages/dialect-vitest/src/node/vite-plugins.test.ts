// B25g: `readVitestConfig` on a project whose config has plugins runs the Vite bridge and hands
// the worker a module host (the factory ref, the data it re-reads the config from, a key for the
// transform cache); a plain `define` becomes the project's globals. What is applied no longer warns.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, test } from 'provino'
import { createVitestConfigReader, readVitestConfig } from './index.ts'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

/**
 * A project inside this package (its git-ignored `.work/`), so the bridge finds `vitest/node` from it
 * as from a real one: not under `node_modules`, which the config loader leaves to Node.
 */
function project(config: string): string {
  const scratch = join(import.meta.dirname, '../../.work')
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'vite-plugins-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'vitest.config.mjs'), config)
  return dir
}

const PLUGIN = "{ name: 'fixture', transform(code) { return code } }"

describe('a config with plugins', () => {
  test('gets a module host the worker makes from the config, and its plain defines as globals', async () => {
    const root = project(
      `export default { plugins: [${PLUGIN}], define: { __FLAG__: 'true', __NAME__: '"x"' } }\n`,
    )
    const read = await readVitestConfig({ cwd: root })
    const [neutral] = read.projects
    expect(neutral?.moduleHost?.factory.export).toBe('viteModuleHost')
    expect(neutral?.moduleHost?.factory.module).toMatch(/transform\/src\/vite\/index\.ts$/)
    expect(neutral?.moduleHost?.options).toMatchObject({
      configFile: join(root, 'vitest.config.mjs'),
      mode: 'test',
      bridge: { export: 'loadViteBridge' },
    })
    // The names of Vite's and Vitest's own plugins, so the worker resolves the config once.
    const { baseline } = neutral?.moduleHost?.options as { readonly baseline: readonly string[] }
    expect(baseline).toContain('vite:oxc')
    expect(neutral?.globalValues).toEqual({ __FLAG__: true, __NAME__: 'x' })
    expect(read.diagnostics.map((d) => d.key)).not.toContain('plugins')
    expect(read.diagnostics.map((d) => d.key)).not.toContain('define')
  })

  test('a define Vitest evaluates in the worker stays refused by name', async () => {
    const root = project(
      `export default { plugins: [${PLUGIN}], define: { 'a.b': 'process.env.X' } }\n`,
    )
    const read = await readVitestConfig({ cwd: root })
    const define = read.diagnostics.find((d) => d.key === 'define')
    expect(define?.message).toContain('a.b')
  })

  test('@vitejs/plugin-react alone gives no module host: Oxc does JSX', async () => {
    const root = project("export default { plugins: [{ name: 'vite:react-babel' }] }\n")
    const read = await readVitestConfig({ cwd: root })
    expect(read.projects[0]?.moduleHost).toBeUndefined()
  })

  test('the JSX settings and the conditions a plugin adds warn by name: no neutral key carries them', async () => {
    const root = project(
      "export default { plugins: [{ name: 'settings', config() { return { resolve: { conditions: ['fixture-condition'] }, oxc: { jsx: { runtime: 'classic' } } } } }] }\n",
    )
    const read = await readVitestConfig({ cwd: root })
    const conditions = read.diagnostics.find((d) => d.key === 'resolve.conditions')
    expect(conditions?.message).toContain('fixture-condition')
    expect(read.diagnostics.map((d) => d.key)).toContain('oxc.jsx')
  })

  test("the reader's own stages give the module host too", async () => {
    const root = project(`export default { plugins: [${PLUGIN}] }\n`)
    const reader = createVitestConfigReader({ cwd: root })
    const source = await reader.find(root)
    const raw = source === undefined ? undefined : await reader.load(source)
    const resolved = await reader.resolve(raw, source ?? { kind: 'file', path: root })
    expect(reader.toNeutral(resolved.value).value[0]?.moduleHost?.factory.export).toBe(
      'viteModuleHost',
    )
  })
})

describe('a config with plugins where Vite is not installed', () => {
  test('applies neither plugins nor define, and warns once for its root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'provino-no-vite-'))
    dirs.push(root)
    const config = `export default { plugins: [${PLUGIN}], define: { __FLAG__: 'true' } }\n`
    writeFileSync(
      join(root, 'a.config.mjs'),
      config.replace('export default {', "export default { test: { name: 'a' },"),
    )
    writeFileSync(
      join(root, 'b.config.mjs'),
      config.replace('export default {', "export default { test: { name: 'b' },"),
    )
    writeFileSync(
      join(root, 'vitest.config.mjs'),
      "export default { test: { projects: ['./a.config.mjs', './b.config.mjs'] } }\n",
    )
    const read = await readVitestConfig({ cwd: root })
    expect(read.projects.map((p) => p.moduleHost)).toEqual([undefined, undefined])
    expect(read.projects.map((p) => p.globalValues)).toEqual([undefined, undefined])
    const vite = read.diagnostics.filter(
      (d) => d.key === 'plugins' && d.message.includes("can't be loaded"),
    )
    expect(vite).toHaveLength(1)
    expect(read.diagnostics.filter((d) => d.key === 'define')).toHaveLength(2)
  })
})

test('a config without plugins reads no bridge and keeps define unapplied', async () => {
  const root = project("export default { define: { __FLAG__: 'true' } }\n")
  const read = await readVitestConfig({ cwd: root })
  expect(read.projects[0]?.moduleHost).toBeUndefined()
  expect(read.projects[0]?.globalValues).toBeUndefined()
  expect(read.diagnostics.map((d) => d.key)).toContain('define')
})
