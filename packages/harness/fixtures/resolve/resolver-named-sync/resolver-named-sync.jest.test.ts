const load = (name: string): Record<string, unknown> => require(name)

test('a specifier only the custom resolver knows is found', () => {
  expect(load('virtual-dep').which).toBe('real')
})
