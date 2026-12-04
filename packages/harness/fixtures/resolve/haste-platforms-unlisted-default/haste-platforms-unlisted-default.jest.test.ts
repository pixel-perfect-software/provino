// One check per test: a status in the golden is Jest's verdict on it. Each module names itself.
const load = (name: string): Record<string, unknown> => require(name)

test('the default platform is tried though platforms does not list it', () => {
  expect(load('./src/a').which).toBe('a.android')
})
test('a listed platform that is not the default is never tried', () => {
  expect(load('./src/c').which).toBe('c')
})
