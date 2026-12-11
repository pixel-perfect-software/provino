/** @provino-isolate realm */
// CommonJS, as the importers of a shared helper are: `./helper` is a static dep of this file.
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } =
  require('node:fs') as typeof import('node:fs')
const { tmpdir } = require('node:os') as typeof import('node:os')
const { join } = require('node:path') as typeof import('node:path')
const load = require('./helper.ts') as (path: string) => unknown

// A project the test writes, whose config file it mocks by its absolute path and then deletes.
test('a virtual mock of a file the test wrote and deletes (b)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-require-b-'))
  const file = join(dir, 'proj', 'jest.config.js')
  mkdirSync(join(dir, 'proj'))
  writeFileSync(file, 'module.exports = { real: true }\n')
  try {
    jest.doMock(file, () => ({ mocked: true }), { virtual: true })
    expect(load(file)).toEqual({ mocked: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
