test('a require of jest-mock that is not installed throws module-not-found', () => {
  expect(() => require('jest-mock')).toThrow(/Cannot find module 'jest-mock' from /)
})
