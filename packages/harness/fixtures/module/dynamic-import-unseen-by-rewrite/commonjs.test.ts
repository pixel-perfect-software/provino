const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

const url = pathToFileURL(join(__dirname, 'dep.mjs')).href

test('import() with a computed specifier', async () => {
  const load = (specifier: string) => import(specifier)
  const loaded = await load(url)
  expect(loaded.default).toBe(42)
  expect(loaded.named).toBe('named')
})

test('import() inside eval, relative to the test file', async () => {
  // biome-ignore lint/security/noGlobalEval: the call under test is an import() inside eval
  const loaded = await eval("import('./dep.mjs')")
  expect(loaded.default).toBe(42)
})

test('import() inside new Function', async () => {
  const load = new Function('specifier', 'return import(specifier)')
  expect((await load(url)).default).toBe(42)
})
