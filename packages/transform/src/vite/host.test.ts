import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'provino'
import { ViteHostError } from './errors.ts'
import { createCodeFilter, createIdFilter, type FilterValue } from './filter.ts'
import { createViteHost, type VitePlugin } from './host.ts'
import { fixturePlugins } from './test-plugins.ts'

const resolveFile = (specifier: string): string | null =>
  ['', '.ts', '.js'].map((ext) => specifier + ext).find((path) => existsSync(path)) ?? null

// Each test plugin is written inline as the plugin shape the host reads.
const plugin = (value: Record<string, unknown> & { readonly name: string }): VitePlugin =>
  value as unknown as VitePlugin

// What the inline plugins below call on their `this`.
interface TestContext {
  parse(code: string): { readonly body: readonly unknown[] }
  warn(message: string): void
  addWatchFile(file: string): void
  getCombinedSourcemap(): { readonly version: number }
  getModuleInfo(id: string): unknown
  readonly environment: { readonly name: string }
}

describe('the four plugins the plan names', () => {
  test('@vitejs/plugin-vue compiles a single-file component', async () => {
    const { root, plugins } = await fixturePlugins('vue')
    const host = createViteHost({ root, plugins })
    await host.buildStart()
    const file = join(root, 'App.vue')
    const out = await host.transform(readFileSync(file, 'utf8'), file)
    assert.ok(out !== null)
    assert.match(out.code, /_sfc_main/)
    assert.match(out.code, /_sfc_ssrRender/)
    assert.deepEqual(host.pluginNames, ['vite:vue'])
  })

  test('@sveltejs/vite-plugin-svelte compiles a component', async () => {
    const { root, plugins } = await fixturePlugins('svelte')
    const host = createViteHost({ root, plugins })
    await host.buildStart()
    const file = join(root, 'Counter.svelte')
    const out = await host.transform(readFileSync(file, 'utf8'), file)
    assert.ok(out !== null)
    assert.match(out.code, /function Counter\(/)
  })

  test('vite-tsconfig-paths maps an alias through this.resolve', async () => {
    const { root, plugins } = await fixturePlugins('tsconfig-paths')
    const host = createViteHost({ root, plugins, resolve: resolveFile })
    await host.buildStart()
    const found = await host.resolveId('@/util', join(root, 'src/main.ts'))
    assert.deepEqual(found, { type: 'file', path: join(root, 'src/util.ts') })
    assert.equal(await host.resolveId('./util', join(root, 'src/main.ts')), null)
  })

  test('vite-plugin-svgr loads an svg as a component (it picks Oxc from the context)', async () => {
    const { root, plugins } = await fixturePlugins('svgr')
    const host = createViteHost({ root, plugins })
    const out = await host.load(join(root, 'logo.svg?react'))
    assert.ok(out !== null)
    assert.match(out.code, /SvgLogo/)
    assert.equal(await host.load(join(root, 'logo.svg')), null)
  })
})

describe('virtual modules and ids', () => {
  const virtual = plugin({
    name: 'virtual',
    resolveId: (source: string) => (source === 'virtual:answer' ? '\0virtual:answer' : null),
    load: (id: string) => (id === '\0virtual:answer' ? 'export default 42' : null),
  })

  test('a \\0 id is a virtual module the host owns, and the host loads it', async () => {
    const host = createViteHost({ root: '/p', plugins: [virtual] })
    assert.deepEqual(await host.resolveId('virtual:answer', '/p/a.ts'), {
      type: 'virtual',
      id: '\0virtual:answer',
      file: false,
    })
    assert.equal((await host.load('\0virtual:answer'))?.code, 'export default 42')
    assert.equal(await host.resolveId('./other', '/p/a.ts'), null)
  })

  test('an absolute id with a query is virtual, a plain absolute id is a file', async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({
          name: 'ids',
          resolveId: (source: string) =>
            source.startsWith('q:') ? `/p/x.vue?${source}` : '/p/x.ts',
        }),
      ],
    })
    assert.deepEqual(await host.resolveId('q:1', undefined), {
      type: 'virtual',
      id: '/p/x.vue?q:1',
      file: true,
    })
    assert.deepEqual(await host.resolveId('plain', undefined), { type: 'file', path: '/p/x.ts' })
  })
})

describe('hooks', () => {
  test('a filter keeps the hook from running', async () => {
    const seen: string[] = []
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({
          name: 'filtered',
          transform: {
            filter: { id: /\.vue$/ },
            handler(code: string, id: string) {
              seen.push(id)
              return code.toUpperCase()
            },
          },
        }),
      ],
    })
    assert.equal(await host.transform('a', '/p/a.ts'), null)
    assert.equal((await host.transform('a', '/p/a.vue'))?.code, 'A')
    assert.deepEqual(seen, ['/p/a.vue'])
  })

  test('a TypeScript module reaches a normal plugin with its types out, a pre plugin with them in', async () => {
    const seen: Record<string, string> = {}
    const record = (name: string, enforce?: 'pre'): VitePlugin =>
      plugin({
        name,
        ...(enforce === undefined ? {} : { enforce }),
        transform: (code: string) => {
          seen[name] = code
          return null
        },
      })
    const host = createViteHost({ root: '/p', plugins: [record('normal'), record('pre', 'pre')] })
    const out = await host.transform('export const a: number = 1\n', '/p/x.ts')
    assert.match(seen.pre ?? '', /: number/)
    assert.doesNotMatch(seen.normal ?? '', /: number/)
    assert.doesNotMatch(out?.code ?? '', /: number/)
  })

  test('plugins run pre, normal, post; transforms thread the code', async () => {
    const step = (name: string, enforce?: 'pre' | 'post'): VitePlugin =>
      plugin({
        name,
        ...(enforce === undefined ? {} : { enforce }),
        transform: (code: string) => `${code}${name}`,
      })
    const host = createViteHost({
      root: '/p',
      plugins: [step('b'), step('c', 'post'), step('a', 'pre')],
    })
    assert.deepEqual(host.pluginNames, ['a', 'b', 'c'])
    // A `.js` id: a TypeScript one is stripped before the normal plugins (the next test).
    assert.equal((await host.transform('>', '/p/x.js'))?.code, '>abc')
  })

  test('the context carries parse, warn, addWatchFile, environment and getCombinedSourcemap', async () => {
    const warnings: string[] = []
    const host = createViteHost({
      root: '/p',
      warn: (message) => warnings.push(message),
      plugins: [
        plugin({
          name: 'ctx',
          transform(this: TestContext, code: string) {
            const program = this.parse(code)
            this.warn('careful')
            this.addWatchFile('/p/dep.txt')
            const map = this.getCombinedSourcemap()
            return `${program.body.length}:${this.environment.name}:${map.version}`
          },
        }),
      ],
    })
    assert.equal((await host.transform('a(); b()', '/p/x.js'))?.code, '2:ssr:3')
    assert.deepEqual(warnings, ['[ctx] careful'])
    assert.deepEqual([...host.watchFiles], ['/p/dep.txt'])
  })

  test('a throwing hook is VITE_PLUGIN_FAILED naming the plugin, with the cause', async () => {
    const boom = new Error('boom')
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({
          name: 'thrower',
          transform: () => {
            throw boom
          },
        }),
      ],
    })
    await assert.rejects(host.transform('a', '/p/x.ts'), (error: unknown) => {
      assert.ok(error instanceof ViteHostError)
      assert.equal(error.code, 'VITE_PLUGIN_FAILED')
      assert.equal(error.plugin, 'thrower')
      assert.equal(error.cause, boom)
      return true
    })
  })
})

describe('what a test run has no use for', () => {
  test('this.getModuleInfo throws VITE_HOOK_UNSUPPORTED naming the plugin', async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({
          name: 'graph-reader',
          transform(this: TestContext) {
            return String(this.getModuleInfo('/p/x.ts'))
          },
        }),
      ],
    })
    await assert.rejects(host.transform('a', '/p/x.ts'), (error: unknown) => {
      assert.ok(error instanceof ViteHostError)
      assert.equal(error.code, 'VITE_HOOK_UNSUPPORTED')
      assert.equal(error.plugin, 'graph-reader')
      assert.match(error.message, /graph-reader.*this\.getModuleInfo/)
      return true
    })
  })

  for (const hook of ['configureServer', 'handleHotUpdate', 'transformIndexHtml']) {
    test(`a plugin with ${hook} is taken and the hook is never called, as Vite's build never calls it`, async () => {
      const called: string[] = []
      const withHook = plugin({
        name: 'dev-only',
        [hook]: () => called.push(hook),
        transform: (code: string) => `${code}!`,
      })
      const host = createViteHost({ root: '/p', plugins: [withHook] })
      await host.buildStart()
      assert.equal((await host.transform('a', '/p/x.js'))?.code, 'a!')
      assert.deepEqual(called, [])
    })
  }

  test('@vitejs/plugin-react is skipped by default, since Oxc does JSX', () => {
    const react = plugin({ name: 'vite:react-babel', transform: (code: string) => `${code}!` })
    assert.deepEqual(createViteHost({ root: '/p', plugins: [react] }).skipped, ['vite:react-babel'])
    const kept = createViteHost({ root: '/p', plugins: [react], includeReact: true })
    assert.deepEqual(kept.pluginNames, ['vite:react-babel'])
  })
})

describe('source maps', () => {
  const map = {
    version: 3,
    sources: ['x.ts'],
    names: [],
    mappings: 'AAAA',
  }

  test('a step that changes the code and gives no map drops the combined map, never a wrong one', async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({
          name: 'a',
          enforce: 'pre',
          transform: (code: string) => ({ code: `${code}a`, map }),
        }),
        plugin({ name: 'b', transform: (code: string) => `\n${code}b` }),
      ],
    })
    const out = await host.transform('>', '/p/x.js')
    assert.equal(out?.code, '\n>ab')
    assert.equal(out?.map, null)
  })

  test('maps from every step compose when each step gives one', async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({ name: 'a', transform: (code: string) => ({ code: `${code}a`, map }) }),
        plugin({ name: 'b', transform: (code: string) => ({ code: `${code}b`, map }) }),
      ],
    })
    assert.equal((await host.transform('>', '/p/x.js'))?.map?.version, 3)
  })

  test('a TypeScript module: a normal plugin that gives a map after the strip composes a v3 map', async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [plugin({ name: 'a', transform: (code: string) => ({ code: `${code}a`, map }) })],
    })
    const out = await host.transform('export const x: number = 1\n', '/p/x.ts')
    assert.doesNotMatch(out?.code ?? '', /: number/)
    assert.equal(out?.map?.version, 3)
  })

  test('a TypeScript module: a normal plugin that changes the code and gives no map drops the map', async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [plugin({ name: 'b', transform: (code: string) => `\n${code}b` })],
    })
    const out = await host.transform('export const x: number = 1\n', '/p/x.ts')
    assert.match(out?.code ?? '', /b$/)
    assert.equal(out?.map, null)
  })
})

/** Whether `text` passes an id filter whose relative globs are under `/r`. */
const passesFilter = (value: FilterValue | undefined, text: string): boolean =>
  createIdFilter(value, '/r')?.(text) ?? true

describe('hook filters', () => {
  test('regular expressions, globs, lists and include/exclude', () => {
    assert.equal(passesFilter(undefined, 'x'), true)
    assert.equal(passesFilter(/\.vue$/, '/a/b.vue'), true)
    assert.equal(passesFilter(/\.vue$/, '/a/b.ts'), false)
    assert.equal(passesFilter('**/*.svg?react', '/a/b.svg?react'), true)
    assert.equal(passesFilter('*.ts', '/a/b.ts'), false)
    assert.equal(passesFilter(['/exact', /y$/], '/exact'), true)
    assert.equal(passesFilter({ include: /\.ts$/, exclude: /\.d\.ts$/ }, '/a.d.ts'), false)
    assert.equal(passesFilter({ include: /\.ts$/, exclude: /\.d\.ts$/ }, '/a.ts'), true)
    assert.equal(passesFilter({ exclude: /node_modules/ }, '/a.ts'), true)
  })

  test('globs: braces, a leading **/ that means a whole segment, character classes', () => {
    assert.equal(passesFilter('**/*.{ts,tsx}', '/p/a.ts'), true)
    assert.equal(passesFilter('**/*.{ts,tsx}', '/p/a.tsx'), true)
    assert.equal(passesFilter('**/*.{ts,tsx}', '/p/a.js'), false)
    assert.equal(passesFilter('**/foo', '/p/foo'), true)
    assert.equal(passesFilter('**/foo', '/p/xfoo'), false)
    assert.equal(passesFilter('**/foo', 'foo'), true)
    assert.equal(passesFilter('**/[ab].ts', '/p/a.ts'), true)
    assert.equal(passesFilter('**/[ab].ts', '/p/c.ts'), false)
  })

  test('a string with no glob character is the exact id', () => {
    assert.equal(passesFilter('/exact/id.ts', '/exact/id.ts'), true)
    assert.equal(passesFilter('/exact/id.ts', '/exact/id.tsx'), false)
  })

  test("a relative glob is joined onto the root, as Vite's getMatcherString does; ids compare with / slashes", () => {
    assert.equal(passesFilter('src/*.vue', '/r/src/a.vue'), true)
    assert.equal(passesFilter('./src/*.vue', '/r/src/a.vue'), true)
    assert.equal(passesFilter('src/*.vue', '/other/src/a.vue'), false)
    assert.equal(passesFilter(/^\/r\/a\.ts$/, '\\r\\a.ts'), true)
  })

  test('a code filter matches code that contains the string, or that a RegExp tests', () => {
    const contains = createCodeFilter('MARK')
    assert.equal(contains?.('const a = MARK + 1'), true)
    assert.equal(contains?.('const a = 1'), false)
    const sticky = /MARK/g
    const tested = createCodeFilter(sticky)
    assert.equal(tested?.('MARK'), true)
    assert.equal(tested?.('MARK'), true)
    assert.equal(createCodeFilter({ include: 'a', exclude: 'b' })?.('ab'), false)
  })
})

describe('Vite 8 hook behaviour', () => {
  test('a transform filtered by code runs on code that contains the string', async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({
          name: 'by-code',
          transform: {
            filter: { code: '__MARK__' },
            handler: (code: string) => code.replace('__MARK__', '1'),
          },
        }),
      ],
    })
    assert.equal((await host.transform('const a = __MARK__', '/p/x.js'))?.code, 'const a = 1')
    assert.equal(await host.transform('const a = 2', '/p/x.js'), null)
  })

  test("a transform filtered by a relative id glob runs on the root's files", async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({
          name: 'by-id',
          transform: { filter: { id: 'src/**/*.js' }, handler: (code: string) => `${code}!` },
        }),
      ],
    })
    assert.equal((await host.transform('a', '/p/src/deep/x.js'))?.code, 'a!')
    assert.equal(await host.transform('a', '/q/src/x.js'), null)
  })

  test("this.resolve skips the plugin's own resolveId by default, so a plugin can re-resolve its id", async () => {
    let calls = 0
    const host = createViteHost({
      root: '/p',
      resolve: (source) => (source === 'self' ? '/p/self.js' : null),
      plugins: [
        plugin({
          name: 'again',
          async resolveId(
            this: { resolve(source: string, importer?: string): Promise<{ id: string } | null> },
            source: string,
            importer?: string,
          ) {
            calls++
            if (calls > 3) throw new Error('resolveId recursed')
            return source === 'self' ? this.resolve(source, importer) : null
          },
        }),
      ],
    })
    assert.deepEqual(await host.resolveId('self', '/p/a.js'), { type: 'file', path: '/p/self.js' })
    assert.equal(calls, 1)
  })

  test("a hook's order sorts it after enforce: order 'pre' runs before a normal plugin's", async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({ name: 'b', transform: (code: string) => `${code}b` }),
        plugin({ name: 'a', transform: { order: 'pre', handler: (code: string) => `${code}a` } }),
        plugin({
          name: 'c',
          enforce: 'pre',
          transform: { order: 'post', handler: (code: string) => `${code}c` },
        }),
      ],
    })
    assert.equal((await host.transform('>', '/p/x.js'))?.code, '>abc')
  })

  test('the TypeScript step reads the whole id: a .vue block with lang.ts reaches a normal plugin stripped', async () => {
    let seen = ''
    const host = createViteHost({
      root: '/p',
      plugins: [
        plugin({
          name: 'sees',
          transform: (code: string) => {
            seen = code
            return null
          },
        }),
      ],
    })
    await host.transform(
      'export const a: number = 1\n',
      '/p/A.vue?vue&type=script&setup=true&lang.ts',
    )
    assert.doesNotMatch(seen, /: number/)
  })

  test('when no plugin after the strip changes the code, the host gives nothing, so the pipeline strips once', async () => {
    const host = createViteHost({
      root: '/p',
      plugins: [plugin({ name: 'reader', transform: () => null })],
    })
    assert.equal(await host.transform('export const a: number = 1\n', '/p/x.ts'), null)
  })
})
