// A CommonJS module in a native project (no dialect) has its own `require` as `module.require`,
// a property that doesn't enumerate, as Node's module object does.
import { expect, test } from 'provino'
import { nativeProject, nativeRunArgs, outcomesByFile, runBin } from './support.ts'

const PROBE = [
  'module.exports = {',
  '  same: module.require === require,',
  "  enumerable: Object.keys(module).includes('require'),",
  "  timers: module.require('timers').setImmediate === require('timers').setImmediate,",
  '}',
  '',
].join('\n')

const TEST = [
  "import { expect, it } from 'provino'",
  "import probe from '../probe.cjs'",
  "it('module.require is its own require', () => {",
  '  expect(probe).toEqual({ same: true, enumerable: false, timers: true })',
  '})',
  '',
].join('\n')

test("a native project's CommonJS module has module.require === require", async () => {
  const dir = await nativeProject({ 'probe.cjs': PROBE, 'tests/a.test.ts': TEST })
  const ran = await runBin('source', nativeRunArgs('forks'), { cwd: dir })
  expect((await outcomesByFile(dir)).get('a.test.ts'), ran.stderr).toBe('passed')
  expect(ran.status).toBe(0)
})
