import * as imported from 'jest-mock'

test('a require of jest-mock loads the project package', () => {
  const required = require('jest-mock')
  expect(required.marker).toBe('project-jest-mock')
  expect(new required.ModuleMocker(globalThis).describe()).toBe('project ModuleMocker')
})

test('an import of jest-mock loads the project package', () => {
  expect(imported.marker).toBe('project-jest-mock')
  expect(typeof imported.ModuleMocker).toBe('function')
})

test('the import and the require are one module', () => {
  expect(require('jest-mock').ModuleMocker).toBe(imported.ModuleMocker)
})
