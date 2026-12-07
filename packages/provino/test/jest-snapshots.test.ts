// B17b, T7.9: `provino jest -u` and `provino jest --ci` reach the snapshot engine, case by case
// against black-box `run` goldens recorded from real Jest 30.5.2 (`packages/harness/fixtures/
// snapshot/`): the exit code, and the bytes of the `.snap` file the run leaves. The bin is a child
// process, with a deadline, as a script or CI would run it.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'provino'
import { observedText } from './mask.ts'
import { loadFixture, materialize, recordedStatuses } from './recorded.ts'
import { spawnCli } from './support.ts'

interface Case {
  readonly name: string
  readonly fixture: string
  /** `--ci` or `--ci=false` is always given, so the CI variable of the machine doesn't decide. */
  readonly args: readonly string[]
}

const CASES: readonly Case[] = [
  {
    name: '-u rewrites a snapshot that differs, writes a new one and removes an obsolete one',
    fixture: 'snapshot/update-all',
    args: ['--ci=false', '-u'],
  },
  {
    name: '--updateSnapshot is -u',
    fixture: 'snapshot/update-all',
    args: ['--ci=false', '--updateSnapshot'],
  },
  {
    name: '--ci writes no snapshot, and a missing one fails the run',
    fixture: 'snapshot/new-ci',
    args: ['--ci'],
  },
  {
    name: '--ci fails the run on an obsolete snapshot and leaves the file as it was',
    fixture: 'snapshot/obsolete-ci',
    args: ['--ci'],
  },
]

describe('provino jest -u and --ci against Jest 30.5.2', () => {
  for (const { name, fixture: id, args } of CASES) {
    it(`${name} (${id})`, async () => {
      const fixture = await loadFixture(id)
      const expected = fixture.golden.observed
      assert.notEqual(expected?.exitCode, undefined, 'the golden records an exit code')
      const captured = Object.entries(expected?.files ?? {})
      assert.ok(captured.length > 0, 'the golden captures a file')
      const project = await materialize(fixture)
      try {
        const ended = await spawnCli(
          ['jest', `--config=${join(project.root, 'jest.config.json')}`, ...args],
          { cwd: project.root },
        )
        assert.equal(ended.signal, null, 'it exited, it was not killed')
        assert.equal(ended.code, expected?.exitCode, ended.stderr)
        for (const [file, bytes] of captured) {
          const left = await readFile(join(project.root, file), 'utf8').catch(() => null)
          assert.equal(left, bytes, file)
        }
      } finally {
        await project.dispose()
      }
    })
  }
})

// B23d B1: a project's `snapshotResolver` (where snapshots are written and read, Jest's texts for
// a resolver that lacks a member or doesn't invert itself) and the snapshot files no test file has
// (DV96: reported, removed under `-u`, through a custom resolver's inverse too). The exit code, the
// captured files and the kept stderr lines equal the goldens. A broken resolver is the case that
// shows Jest's order: each file fails with the resolver's error, then `updateSnapshotState` builds
// the resolver again, throws before `onRunComplete`, and Jest prints the error and no totals; so
// does `provino jest` (the kept lines are the file failures alone).
const RESOLVER_AND_OBSOLETE: readonly string[] = [
  'snapshot/resolver-custom',
  'snapshot/resolver-esm-default',
  'snapshot/resolver-esm-named',
  'snapshot/resolver-inconsistent',
  'snapshot/resolver-missing-member',
  'cli/report-snapshot-obsolete-file',
  'cli/report-snapshot-obsolete-file-update',
]

describe('provino jest: snapshotResolver and obsolete snapshot files against Jest 30.5.2', () => {
  for (const id of RESOLVER_AND_OBSOLETE) {
    it(id, async () => {
      const fixture = await loadFixture(id)
      const expected = fixture.golden.observed
      assert.notEqual(expected?.exitCode, undefined, 'the golden records an exit code')
      const argv = fixture.manifest.run?.argv?.jest ?? []
      const project = await materialize(fixture)
      try {
        const ended = await spawnCli(
          ['jest', `--config=${join(project.root, 'jest.config.json')}`, ...argv],
          { cwd: project.root },
        )
        assert.equal(ended.signal, null, 'it exited, it was not killed')
        assert.equal(ended.code, expected?.exitCode, ended.stderr)
        for (const [file, bytes] of Object.entries(expected?.files ?? {})) {
          const left = await readFile(join(project.root, file), 'utf8').catch(() => null)
          assert.equal(left, bytes, file)
        }
        const kept = observedText(ended.stderr, {
          roots: [project.root],
          keepLines: fixture.manifest.run?.keepLines,
        })
        assert.equal(kept, expected?.stderr, 'the kept stderr lines')
      } finally {
        await project.dispose()
      }
    })
  }
})

// A snapshot mismatch inside a `.failing` test: jest-snapshot does not hold it back (`testFailing`),
// so the matcher throws at the call and a test that catches it passes, which a failing test may
// not. The statuses, the exit code and the .snap bytes equal the goldens, in write mode and in CI.
describe('provino jest: a snapshot mismatch inside a failing test against Jest 30.5.2', () => {
  for (const [id, flag] of [
    ['snapshot/failing-mismatch', '--ci=false'],
    ['snapshot/failing-mismatch-ci', '--ci'],
  ] as const) {
    it(id, async () => {
      const fixture = await loadFixture(id)
      const expected = fixture.golden.observed
      const project = await materialize(fixture)
      try {
        const outputFile = join(project.root, 'results.json')
        const ended = await spawnCli(
          [
            'jest',
            `--config=${join(project.root, 'jest.config.json')}`,
            flag,
            '--json',
            `--outputFile=${outputFile}`,
          ],
          { cwd: project.root },
        )
        assert.equal(ended.signal, null, 'it exited, it was not killed')
        assert.equal(ended.code, expected?.exitCode, ended.stderr)
        for (const [file, bytes] of Object.entries(expected?.files ?? {})) {
          const left = await readFile(join(project.root, file), 'utf8').catch(() => null)
          assert.equal(left, bytes, file)
        }
        const results = JSON.parse(await readFile(outputFile, 'utf8')) as {
          testResults: { assertionResults: { title: string; status: string }[] }[]
        }
        const got = results.testResults.flatMap((r) =>
          r.assertionResults.map((a) => `${a.title}: ${a.status}`),
        )
        const want = [...recordedStatuses(fixture.golden).entries()].map(
          ([key, status]) => `${key.split('::').slice(1).join('::')}: ${status}`,
        )
        assert.deepEqual(got.sort(), want.sort())
      } finally {
        await project.dispose()
      }
    })
  }
})
