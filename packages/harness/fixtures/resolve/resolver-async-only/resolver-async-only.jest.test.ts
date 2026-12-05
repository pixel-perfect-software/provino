const load = (name: string): Record<string, unknown> => require(name)

test('the async hook is not used by a synchronous require', () => {
  expect(() => load('virtual-dep')).toThrow(/Cannot find module 'virtual-dep'/)
})
