// One check per test: a status in the golden is Jest's verdict on it.
// The bare `fs` is the case, so the protocol rule is off for the file.
/* biome-ignore-all lint/style/useNodejsImportProtocol: the bare name is the case */
test('require of a core module does not reach the custom resolver', () => {
  expect(typeof require('fs').readFileSync).toBe('function')
  expect(typeof require('node:fs').readFileSync).toBe('function')
  expect(require('fs')).toBe(require('node:fs'))
  expect(typeof require('node:test')).toBe('function')
})
