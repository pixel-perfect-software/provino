// A package that defines a registered `Symbol.for` key non-configurably on the global (signal-exit
// 4's shared emitter) leaves a key the restore can never delete. It is process-wide by design, so
// the worker prints no "left a global behind" warning and is reused for the next file; a
// non-configurable string key is still a leak, which warns and recycles the worker.
import assert from 'node:assert/strict'
import { describe, it } from 'provino'
import { notedPids, noting, spawnCli, trackedProjects } from './support.ts'

const makeProject = trackedProjects()

const defining = (name: string, pidFile: string, define: string): string =>
  noting(name, pidFile, [define])

/**
 * The Jest dialect at `registry`, pinned: the warning is about the worker's own global, which a
 * file writes only at that tier (at `realm` a file's global is its vm context's, gone with it).
 */
const REGISTRY_CONFIG =
  "export default { dialect: 'jest', include: ['tests/**/*.test.js'], isolation: 'registry' }\n"

async function runTwoFiles(
  first: string,
  second: string,
  extra: Readonly<Record<string, string>> = {},
): Promise<{ readonly output: string; readonly pids: readonly number[] }> {
  const project = await makeProject(
    (dir) => ({
      'tests/a.test.js': defining('a', `${dir}/pids.txt`, first),
      'tests/b.test.js': defining('b', `${dir}/pids.txt`, second),
      ...extra,
    }),
    REGISTRY_CONFIG,
  )
  const ended = await spawnCli(
    ['run', '--config', project.config, '--pool', 'forks', '--maxWorkers', '1'],
    {
      cwd: project.dir,
    },
  )
  assert.equal(ended.code, 0, `${ended.stdout}\n${ended.stderr}`)
  return {
    output: `${ended.stdout}${ended.stderr}`,
    pids: await notedPids(project.path('pids.txt')),
  }
}

describe('a non-configurable global a file defines', () => {
  it('is no leak when its key is a registered symbol: no warning, the worker is reused', async () => {
    const define =
      "  Object.defineProperty(globalThis, Symbol.for('signal-exit emitter'), { value: {}, configurable: false })"
    const { output, pids } = await runTwoFiles(define, '')
    assert.doesNotMatch(output, /left \d+ global/)
    assert.equal(pids.length, 2)
    assert.equal(pids[0], pids[1], 'both files ran in one worker')
  })

  it("is no leak for the temp-dir package's resolved directory, defined the way it does: no warning, the worker is reused", async () => {
    const define = [
      "  const key = Symbol.for('__RESOLVED_TEMP_DIRECTORY__')",
      "  if (!globalThis[key]) Object.defineProperty(globalThis, key, { value: '/tmp' })",
    ].join('\n')
    const { output, pids } = await runTwoFiles(define, define)
    assert.doesNotMatch(output, /left \d+ global/)
    assert.equal(pids.length, 2)
    assert.equal(pids[0], pids[1], 'both files ran in one worker')
  })

  it('is still reported when a project module defines its own registered key, unguarded: the next file defines it again', async () => {
    const load = "  require('../lib/registry.js')"
    const { output, pids } = await runTwoFiles(load, load, {
      'lib/registry.js':
        "Object.defineProperty(globalThis, Symbol.for('app.registry'), { value: {}, configurable: false })\n",
    })
    assert.match(output, /left 1 global behind/)
    assert.notEqual(pids[0], pids[1], 'the second file got a new worker')
  })

  it('is still reported when a project module defines its own registered key, guarded: the next file sees none of the first', async () => {
    const load = "  expect(require('../lib/guarded.js')).toBe(1)"
    const { output, pids } = await runTwoFiles(load, load, {
      'lib/guarded.js': [
        "const key = Symbol.for('app.registry')",
        'if (!globalThis[key]) Object.defineProperty(globalThis, key, { value: { loads: 0 }, configurable: false })',
        'module.exports = ++globalThis[key].loads',
        '',
      ].join('\n'),
    })
    assert.match(output, /left 1 global behind/)
    assert.notEqual(pids[0], pids[1], 'the second file got a new worker')
  })

  it('is a leak when its key is a string: warns and recycles the worker', async () => {
    const define =
      "  Object.defineProperty(globalThis, 'provinoStuckGlobal', { value: 1, configurable: false })"
    const { output, pids } = await runTwoFiles(define, '')
    assert.match(output, /left 1 global behind/)
    assert.equal(pids.length, 2)
    assert.notEqual(pids[0], pids[1], 'the second file got a new worker')
  })
})
