// B25g (T3.9): `viteModuleHost`, the module host a worker of a project with plugins makes, over the
// fixtures' real plugins: the config read again through the bridge (the project's own
// `vitest/node`), each plugin's output rendered, a virtual module, a hook the host can't serve, and
// the transform cache meeting a plugin whose output changed.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { JsonValue, ModuleHost } from '@provino/types'
import { afterAll, describe, expect, test } from 'provino'
import { createPipeline } from '../pipeline.ts'
import { createViteHost, type VitePlugin } from './host.ts'
import { viteModuleHost } from './module-host.ts'

const FIXTURES = join(import.meta.dirname, '../../fixtures/vite')
// A ref, not an import: this package imports no dialect; the worker loads the bridge by path.
const BRIDGE = join(import.meta.dirname, '../../../dialect-vitest/src/vite-bridge/index.ts')
// Rendered modules are written under the package (so `vue`, `svelte` and `react` resolve from it).
const WORK = join(import.meta.dirname, '../../.work/vite-module-host')

afterAll(() => rmSync(WORK, { recursive: true, force: true }))

function resolveFile(specifier: string, importer: string | undefined): string | null {
  if (importer === undefined || !specifier.startsWith('/')) return null
  return ['', '.ts', '.js'].map((ext) => specifier + ext).find((path) => existsSync(path)) ?? null
}

function hostFor(name: string, config = 'vite.config.mjs'): Promise<ModuleHost> {
  const root = join(FIXTURES, name)
  const options: JsonValue = {
    configFile: join(root, config),
    mode: 'test',
    bridge: { module: BRIDGE, export: 'loadViteBridge' },
  }
  return viteModuleHost({ root, options, resolve: resolveFile })
}

const REACT: string = 'react'
const REACT_DOM_SERVER: string = 'react-dom/server'

let written = 0
/**
 * The host's output as a module of its own, imported. An import the host resolves to a virtual
 * module (vue's `plugin-vue:export-helper`) is loaded through the host, as the loader does.
 */
async function evaluate(code: string, host?: ModuleHost): Promise<Record<string, unknown>> {
  mkdirSync(WORK, { recursive: true })
  let text = code
  for (const [, specifier = ''] of code.matchAll(/from ['"]([^'"]+)['"]/g)) {
    const found = await host?.resolveId(specifier, join(WORK, 'index.js'))
    if (found?.type !== 'virtual') continue
    const loaded = await evaluateFile((await host?.load(found.id))?.code ?? '')
    text = text
      .replaceAll(`'${specifier}'`, `'${loaded}'`)
      .replaceAll(`"${specifier}"`, `"${loaded}"`)
  }
  return (await import(evaluateFile(text))) as Record<string, unknown>
}

function evaluateFile(code: string): string {
  const file = join(WORK, `m${written++}.mjs`)
  writeFileSync(file, code)
  return pathToFileURL(file).href
}

async function compiled(host: ModuleHost, id: string, source?: string): Promise<string> {
  const loaded = await host.load(id)
  const code = loaded?.code ?? source ?? ''
  const out = await host.transform(code, id)
  const result = out?.code ?? loaded?.code
  expect(result).toBeDefined()
  return result ?? ''
}

describe('the four plugins render', () => {
  test('@vitejs/plugin-vue: a single-file component renders on the server', async () => {
    const host = await hostFor('vue')
    const id = join(FIXTURES, 'vue/App.vue')
    const module = await evaluate(await compiled(host, id, readFileSync(id, 'utf8')), host)
    const { createSSRApp } = await import('vue')
    const { renderToString } = await import('vue/server-renderer')
    const html = await renderToString(createSSRApp(module.default as never))
    expect(html).toBe('<button>0</button>')
  })

  test('@sveltejs/vite-plugin-svelte: a component renders on the server', async () => {
    const host = await hostFor('svelte')
    const id = join(FIXTURES, 'svelte/Counter.svelte')
    const module = await evaluate(await compiled(host, id, readFileSync(id, 'utf8')))
    const { render } = await import('svelte/server')
    const { body } = render(module.default as never, { props: {} })
    expect(body).toContain('<button>0</button>')
  })

  test('vite-plugin-svgr: an svg loads as a React component that renders', async () => {
    const host = await hostFor('svgr')
    const module = await evaluate(await compiled(host, join(FIXTURES, 'svgr/logo.svg?react')))
    // No React types in the workspace: the two functions the render needs, typed here.
    const { createElement }: { createElement(type: unknown): unknown } = await import(REACT)
    const { renderToStaticMarkup }: { renderToStaticMarkup(element: unknown): string } =
      await import(REACT_DOM_SERVER)
    const html = renderToStaticMarkup(createElement(module.default as never))
    expect(html).toContain('<circle cx="5" cy="5" r="4">')
  })

  test('vite-tsconfig-paths: an alias resolves to the file, which loads', async () => {
    const host = await hostFor('tsconfig-paths')
    const root = join(FIXTURES, 'tsconfig-paths')
    const found = await host.resolveId('@/util', join(root, 'src/main.ts'))
    expect(found).toEqual({ type: 'file', path: join(root, 'src/util.ts') })
    const path = found?.type === 'file' ? found.path : ''
    const module = (await import(pathToFileURL(path).href)) as { readonly util: number }
    expect(module.util).toBe(1)
  })
})

describe('virtual modules and what the host refuses', () => {
  test("a \\0 id a plugin resolves is the host's virtual module, which it loads", async () => {
    const host = await hostFor('virtual', 'vite.config.ts')
    const found = await host.resolveId('virtual:fixture', join(FIXTURES, 'virtual/a.ts'))
    expect(found).toEqual({ type: 'virtual', id: '\0virtual:fixture', file: false })
    const module = await evaluate((await host.load('\0virtual:fixture'))?.code ?? '')
    expect(module.value).toBe(42)
  })

  test('a hook that asks for the module graph is VITE_HOOK_UNSUPPORTED, naming the plugin', async () => {
    const host = await hostFor('virtual', 'vite.config.ts')
    const id = join(FIXTURES, 'virtual/graph.ts')
    await expect(host.transform('export const graph = 1\n', id)).rejects.toMatchObject({
      code: 'VITE_HOOK_UNSUPPORTED',
      plugin: 'fixture-module-graph',
    })
  })

  test('a TypeScript module no plugin changes after the strip comes back unchanged, for the pipeline to strip once', async () => {
    const host = await hostFor('virtual', 'vite.config.ts')
    // The graph plugin is the only transform; it throws on graph.ts and leaves any other id alone.
    const out = await host.transform(
      'const a: number = 1\nexport { a }\n',
      join(FIXTURES, 'virtual/b.ts'),
    )
    expect(out).toBeNull()
  })
})

describe('the transform cache', () => {
  test('a plugin whose output changes gets a new entry, never a stale hit; the same output hits', async () => {
    const cacheDir = join(WORK, 'cache')
    const id = join(WORK, 'marked.ts')
    const source = 'export const marked: string = __MARK__\n'
    const hostOf = (value: string) =>
      createViteHost({
        root: WORK,
        plugins: [
          {
            name: 'fixture-marker',
            transform: (code: string) => code.replace('__MARK__', JSON.stringify(value)),
          } as unknown as VitePlugin,
        ],
      })
    const through = async (value: string): Promise<string> => {
      const hosted = await hostOf(value).transform(source, id)
      const pipeline = createPipeline({
        root: WORK,
        typescript: 'oxc',
        tsconfig: false,
        hoist: null,
        cache: { dir: cacheDir },
      })
      return pipeline.transform({
        filename: id,
        source: hosted?.code ?? source,
        role: 'source',
        consumer: 'import',
        instrument: false,
      }).code
    }
    expect(await through('one')).toContain('"one"')
    expect(await through('two')).toContain('"two"')
    expect(await through('one')).toContain('"one"')
  })
})
