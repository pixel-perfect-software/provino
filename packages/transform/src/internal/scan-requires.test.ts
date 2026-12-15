import { expect, test } from 'provino'
import { scanRequires } from './imports.ts'

test('lists each literal specifier once, in source order, for require, import and import()', () => {
  const code = [
    "const a = require('./a')",
    "const again = require('./a')",
    "import b from './b'",
    "export * from './c'",
    "const d = import('./d')",
    'const computed = require(name)',
  ].join('\n')
  expect(scanRequires('/p/x.js', code)).toEqual(
    ['./b', './c', './a', './d'].sort((x, y) => code.indexOf(x) - code.indexOf(y)),
  )
})

test('a file that does not parse has no dependencies', () => {
  expect(scanRequires('/p/x.js', 'const = (')).toEqual([])
})
