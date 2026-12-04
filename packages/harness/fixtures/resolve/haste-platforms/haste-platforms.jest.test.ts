// One check per test: a status in the golden is Jest's verdict on it. Each module names itself.
const load = (name: string): Record<string, unknown> => require(name)

test('the default platform wins over native, another platform and the plain file', () => {
  expect(load('./src/a').which).toBe('a.ios')
})
test('native comes before the plain file', () => {
  expect(load('./src/b').which).toBe('b.native')
})
test('a platform that is neither the default nor native is never tried', () => {
  expect(load('./src/c').which).toBe('c')
})
test('a file that exists only as .native is found', () => {
  expect(load('./src/d').which).toBe('d.native')
})
test('an explicit extension names the plain file', () => {
  expect(load('./src/a.ts').which).toBe('a')
})
test('a shim that re-exports its platform file reaches it', () => {
  expect(load('./src/Platform.ts').OS).toBe('ios')
})
test('a directory index takes the platform file', () => {
  expect(load('./src/dir').which).toBe('dir/index.ios')
})
test('a package main and its own requires take the platform file', () => {
  expect(load('plat-pkg')).toMatchObject({ which: 'main.ios', impl: 'impl.ios' })
})
test('every platform extension comes before every plain one', () => {
  expect(load('plat-pkg').order).toBe('order.ios.json')
})
