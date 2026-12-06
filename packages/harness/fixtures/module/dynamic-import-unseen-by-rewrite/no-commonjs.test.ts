const name = 'dep'

test('import() with a computed specifier in a file with no CommonJS syntax', async () => {
  const loaded = await import(`./${name}.mjs`)
  expect(loaded.default).toBe(42)
})
