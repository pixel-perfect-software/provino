// One check per test: a status in the golden is Jest's verdict on it. Each module names itself.
const load = (name: string): Record<string, unknown> => require(name)

test('native comes before the plain file with no default platform', () => {
  expect(load('./src/b').which).toBe('b.native')
})
test('an unlisted platform is never tried', () => {
  expect(load('./src/a').which).toBe('a')
})
