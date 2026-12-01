// B17c end to end: a project on `jest-environment-jsdom`, with a mapper and two docblocks, read by
// the Jest config reader and run through `provino jest` (D44: the project's own environment
// package, run through the adapter). Held to the verdicts real Jest 30.5.2 recorded for the same
// trees (`env/*`), test by test: each test's status is the recorded one (a declared divergence
// aside), and real Jest run live on the same temp tree gives the same statuses again.
import assert from 'node:assert/strict'
import { describe, it } from 'provino'
import { liveJest, provinoRun, sorted } from './live-jest.ts'
import { loadFixture, materialize } from './recorded.ts'
import { linkEnvironments } from './recorded-run.ts'
import { spawnCli } from './support.ts'

/**
 * Tests Jest passes and Provino fails today, declared (DV181's limit, Track 8 R5): under the
 * `registry` tier test code runs in the worker's realm, and `orchestrator.windowIntrinsics:
 * 'worker'` roots a jsdom window's classes in the worker's `Object` and `Error`, so code jsdom
 * runs inside the window (a `<script>`) sees them outside its own. T2.8 (the realm tier) is the fix.
 */
const DECLARED: Readonly<Record<string, readonly string[]>> = {
  'env/realm-window-script': [
    'a script sees a div as an instance of its Object',
    'a script sees a DOMException as an instance of its Error',
    'a script sees the window as an instance of its Object',
    'a script patching its Object.prototype is seen on the window and on nodes',
    "a script's own Object.prototype methods are the window's",
    'an iterator of a jsdom collection is an instance of the test Object',
  ],
}

const PROJECTS = [
  ['env/realm-instanceof', 'the realm checks (Track 8 R5)'],
  ['env/realm-domexception', "a DOMException is an instance of the test's Error"],
  ['env/realm-window-script', 'the realm checks of code jsdom runs inside the window'],
  ['env/jsdom-project', 'every file passes, with its docblocks and mapper'],
  ['env/jsdom-window-events', 'window methods inherited from EventTarget run on the global'],
  ['env/conditions-jsdom', "jsdom's `browser` export condition (T8.7)"],
  ['env/conditions-custom', '`customExportConditions: [""]` drops `browser` (T8.7)'],
  ['env/conditions-node', "the node environment's `node` condition (T8.7)"],
] as const

describe('a Jest project on its own environment, against Jest 30.5.2', () => {
  for (const [id, title] of PROJECTS) {
    it(`${id}: ${title}`, async () => {
      const fixture = await loadFixture(id)
      const project = await materialize(fixture)
      try {
        await linkEnvironments(project.root)
        const recorded = new Map<string, string>()
        for (const file of fixture.golden.files) {
          for (const test of file.tests ?? []) {
            recorded.set(`${file.file}::${test.id.path.join(' ')}`, test.status)
          }
        }
        // What Provino should give: the recorded status, but a declared divergence fails.
        const expected = new Map(recorded)
        for (const [key] of expected) {
          if ((DECLARED[id] ?? []).some((name) => key.endsWith(`::${name}`))) {
            expected.set(key, 'failed')
          }
        }
        assert.ok(recorded.size > 0)
        assert.deepEqual(sorted(await liveJest(project.root)), sorted(recorded))
        const ended = await provinoRun(project.root)
        assert.deepEqual(sorted(ended.statuses), sorted(expected), ended.stderr)
        const failing = [...expected.values()].some((status) => status !== 'passed')
        assert.equal(ended.code, failing ? 1 : 0, ended.stderr)
        const cli = await spawnCli(['jest', '--ci', '-c', 'jest.config.json'], {
          cwd: project.root,
        })
        assert.equal(cli.code, ended.code, cli.stderr)
        assert.doesNotMatch(cli.stderr, /not applied/)
      } finally {
        await project.dispose()
      }
    })
  }
})
