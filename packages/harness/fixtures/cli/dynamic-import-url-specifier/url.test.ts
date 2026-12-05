import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

test('import() of a URL loads the module it names', async () => {
  const ns = await import(new URL('./target.ts', import.meta.url))
  expect(ns.value).toBe(42)
})

test("import() of pathToFileURL's result loads the module", async () => {
  const ns = await import(pathToFileURL(join(import.meta.dirname, 'target.ts')))
  expect(ns.value).toBe(42)
})

test('import() of an object reads its toString', async () => {
  const ns = await import({ toString: () => './target.ts' })
  expect(ns.value).toBe(42)
})

test('import() of a Symbol returns a promise that rejects with a TypeError', async () => {
  const pending = import(Symbol('specifier'))
  expect(pending).toBeInstanceOf(Promise)
  await expect(pending).rejects.toThrow(TypeError)
})
