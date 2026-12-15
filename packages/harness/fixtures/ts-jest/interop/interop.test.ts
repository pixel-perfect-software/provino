import { describe, expect, jest, test } from '@jest/globals'
import callable from './callable'
import * as cjsNamespace from './cjs'
import cjsDefault, { greet } from './cjs'
import main, * as esmNamespace from './esm'

test('a default import of a CommonJS module is module.exports', () => {
  expect(cjsDefault.label).toBe('cjs')
  expect(callable()).toBe('called')
})

test('a named import reads the property', () => {
  expect(greet()).toBe('hi')
})

test('a namespace import reads the properties', () => {
  expect(cjsNamespace.label).toBe('cjs')
  expect(cjsNamespace.greet()).toBe('hi')
})

test('an ES module has a default and named exports', () => {
  expect(main()).toBe('main')
  expect(esmNamespace.greet()).toBe('esm')
})

test('jest.spyOn works on an ES-module namespace', () => {
  const spy = jest.spyOn(esmNamespace, 'greet').mockReturnValue('spied')
  expect(esmNamespace.greet()).toBe('spied')
  spy.mockRestore()
  expect(esmNamespace.greet()).toBe('esm')
})

test('jest.spyOn on a CommonJS namespace import throws', () => {
  expect(() => jest.spyOn(cjsNamespace, 'greet')).toThrow()
})
