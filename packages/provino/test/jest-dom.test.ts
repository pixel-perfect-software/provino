// B17c end to end: a project on `jest-environment-jsdom`, with a mapper and two docblocks, read by
// the Jest config reader and run through `provino jest` (D44: the project's own environment
// package, run through the adapter). Held to the verdicts real Jest 30.5.2 recorded for the same
// trees (`env/*`), test by test: each test's status is the recorded one, and real Jest run live on
// the same temp tree gives the same statuses again. At the realm tier (D283) the test runs in the
// window's own context, so code jsdom runs inside the window (a `<script>`) sees its own `Object`
// and `Error` as the test does (`env/realm-window-script`).
import assert from 'node:assert/strict'
import { describe, it } from 'provino'
import { liveJest, provinoRun, sorted } from './live-jest.ts'
import { loadFixture, materialize } from './recorded.ts'
import { linkEnvironments } from './recorded-run.ts'
import { spawnCli } from './support.ts'

const PROJECTS = [
  ['env/realm-instanceof', 'the realm checks (Track 8 R5)'],
  ['env/realm-domexception', "a DOMException is an instance of the test's Error"],
  ['env/realm-window-script', 'the realm checks of code jsdom runs inside the window'],
  ['env/jsdom-project', 'every file passes, with its docblocks and mapper'],
  ['env/jsdom-window-events', 'window methods inherited from EventTarget run on the global'],
  ['env/window-self-references', "window, self, top and parent are the window's own getters"],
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
        assert.ok(recorded.size > 0)
        const expected = sorted(recorded)
        assert.deepEqual(sorted(await liveJest(project.root)), expected)
        const ended = await provinoRun(project.root)
        assert.deepEqual(sorted(ended.statuses), expected, ended.stderr)
        const failing = [...recorded.values()].some((status) => status !== 'passed')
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
