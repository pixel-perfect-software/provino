// jest-resolve has no extension alias: a `.js` specifier never finds a `.ts` source, nor `.cjs` a `.cts`.
type Which = { readonly which: string }

test('a .js specifier loads the .js file beside a .ts one', () => {
  expect((require('./x.js') as Which).which).toBe('x js')
})

test('a .cjs specifier loads the .cjs file beside a .cts one', () => {
  expect((require('./y.cjs') as Which).which).toBe('y cjs')
})

test('a .js specifier does not find a lone .ts source', () => {
  expect(() => require('./only.js')).toThrow("Cannot find module './only.js'")
})
