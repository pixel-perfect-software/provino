// Each title is what the import gave.

import devProd from 'dev-prod'
import esmoduleCjs from 'esmodule-cjs'
import requireMissing from 'require-missing'

test(`an exports map whose require target is missing gives ${requireMissing}`, () => {
  expect(requireMissing).toBe('import target')
})

test(`the default import of an __esModule CommonJS package is ${JSON.stringify(esmoduleCjs)}`, () => {
  expect(esmoduleCjs).toEqual({ default: 'the default export', named: 'named' })
})

test(`customExportConditions is not read: the package gives the ${devProd}`, () => {
  expect(devProd).toBe('production build')
})

test('a module.exports file in a "type": "module" package is refused', async () => {
  await expect(import('type-module-cjs')).rejects.toThrow(
    'module is not defined in ES module scope',
  )
})
