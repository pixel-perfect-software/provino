// The shared replay helper (`recorded-run.ts`): it must run `provino jest` under the environment
// the recorder gave Jest, refuse what it can't build, read each capture through the recorder's own
// steps, and never let a missing file pass for an equal one.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, it } from 'provino'
import type { Json } from './mask.ts'
import {
  type RecordedFixture,
  type RecordedManifest,
  sortedByProject,
  sortedByProjectJson,
} from './recorded.ts'
import {
  assertMatchesGolden,
  RESULTS,
  type RecordedRun,
  recordedFile,
  recordedStream,
  replayCommand,
  replayEnv,
  runFixture,
  skippedOnThisNode,
} from './recorded-run.ts'

const made: string[] = []
afterAll(async () => {
  await Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true })))
})

/** A fixture with one test file, `body` being its test's body. */
async function fixtureOf(
  manifest: Partial<RecordedManifest> & Pick<RecordedManifest, 'run'>,
  body: string,
  extraFiles: Readonly<Record<string, string>> = {},
): Promise<RecordedFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'recorded-run-'))
  made.push(dir)
  await writeFile(join(dir, 'a.test.ts'), `it('probe', () => {\n${body}\n})\n`)
  for (const [file, text] of Object.entries(extraFiles)) {
    await mkdir(dirname(join(dir, file)), { recursive: true })
    await writeFile(join(dir, file), text)
  }
  return {
    id: 'inline/probe',
    dir,
    manifest: { description: 'a probe', ...manifest },
    golden: { files: [] },
  }
}

const EXACT = { exact: true, argv: { jest: ['--ci=false'] }, capture: ['exitCode'] } as const

describe('provinoOn runs under the environment the recorder gave Jest', () => {
  it('a null in env removes an inherited variable from the child', async () => {
    process.env.B23E_REPLAY_PROBE = 'inherited'
    try {
      const control = await fixtureOf(
        { run: EXACT },
        "expect(process.env.B23E_REPLAY_PROBE).toBe('inherited')",
      )
      assert.equal(
        (await runFixture(control)).code,
        0,
        'the variable is inherited without the null',
      )
      const removed = await fixtureOf(
        { run: EXACT, env: { B23E_REPLAY_PROBE: null, NO_COLOR: null } },
        'expect(process.env.B23E_REPLAY_PROBE).toBeUndefined()\nexpect(process.env.NO_COLOR).toBeUndefined()',
      )
      assert.equal((await runFixture(removed)).code, 0)
    } finally {
      delete process.env.B23E_REPLAY_PROBE
    }
  })

  it('git in the replay can never find the checkout’s repository', async () => {
    const fixture = await fixtureOf(
      { run: EXACT },
      `const { execFileSync } = require('node:child_process')
let found = ''
try {
  found = String(execFileSync('git', ['rev-parse', '--git-dir'], { stdio: 'pipe' }))
} catch {}
expect(found).toBe('')`,
    )
    // The default parent is inside this checkout, whose repository `git` would otherwise find.
    assert.equal((await runFixture(fixture)).code, 0)
  })

  it('replayEnv: the recorder’s base, hermetic git, the fixture’s env, then every null removed', () => {
    process.env.GIT_DIR = '/elsewhere'
    process.env.LC_TIME = 'xx'
    process.env.B23E_NULLED = '1'
    try {
      const env = replayEnv(
        { description: 'x', env: { B23E_NULLED: null, CI: 'false', EXTRA: 'e' } },
        '/work/parent/project',
      )
      assert.equal(env.GIT_DIR, undefined)
      assert.equal(env.LC_TIME, undefined)
      assert.equal(env.GIT_CEILING_DIRECTORIES, '/work/parent')
      assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null')
      assert.equal(env.B23E_NULLED, undefined)
      assert.equal(env.CI, 'false')
      assert.equal(env.EXTRA, 'e')
      assert.equal(env.NO_COLOR, '1')
      assert.equal(env.TZ, 'UTC')
    } finally {
      delete process.env.GIT_DIR
      delete process.env.LC_TIME
      delete process.env.B23E_NULLED
    }
  })
})

describe('provinoOn refuses what it does not build', () => {
  it('a fixture with scm', async () => {
    const fixture = await fixtureOf({ run: EXACT, scm: { steps: [{ commit: 'c' }] } }, '')
    await assert.rejects(runFixture(fixture), /"scm"/)
  })

  it('an exact fixture with a Jest config of its own', async () => {
    for (const [file, text] of [
      ['jest.config.js', 'module.exports = {}'],
      ['package.json', '{ "jest": {} }'],
    ] as const) {
      const fixture = await fixtureOf({ run: EXACT }, '', { [file]: text })
      await assert.rejects(runFixture(fixture), new RegExp(file.replace('.', '\\.')))
    }
  })
})

describe('a golden pinned to other Node majors', () => {
  const major = Number.parseInt(process.versions.node, 10)
  const skips = (): { notes: string[]; skip(note: string): void } => {
    const notes: string[] = []
    return { notes, skip: (note) => void notes.push(note) }
  }

  it('is skipped with the reason, and never run', async () => {
    const other = major === 24 ? 26 : 24
    const fixture = await fixtureOf({ run: EXACT, nodeMajors: { jest: [other] } }, '')
    const t = skips()
    assert.equal(await skippedOnThisNode(t, fixture), true)
    assert.deepEqual(t.notes, [`inline/probe: checked on Node ${other} only (this is ${major})`])
    await assert.rejects(runFixture(fixture), /skippedOnThisNode/)
  })

  it('runs when it lists the current major, or has no pin', async () => {
    for (const pin of [{ nodeMajors: { jest: [major, major + 100] } }, {}]) {
      const fixture = await fixtureOf({ run: EXACT, ...pin }, '')
      const t = skips()
      assert.equal(await skippedOnThisNode(t, fixture), false)
      assert.deepEqual(t.notes, [])
    }
  })

  it('names every pinned major, against an explicit Node major', async () => {
    const fixture = await fixtureOf({ run: EXACT, nodeMajors: { jest: [24, 26] } }, '')
    const t = skips()
    assert.equal(await skippedOnThisNode(t, fixture, 22), true)
    assert.match(t.notes.join(), /checked on Node 24, 26 only \(this is 22\)/)
    assert.equal(await skippedOnThisNode(skips(), fixture, 26), false)
  })
})

describe('the command', () => {
  it('passes nodeFlags before the bin, and exactly the fixture’s argv under exact', async () => {
    const fixture = await fixtureOf(
      {
        run: { ...EXACT, argv: { jest: ['--ci=false', '--json'] } },
        nodeFlags: ['--stack-size=900'],
      },
      '',
    )
    assert.deepEqual(replayCommand(fixture, '/root', ['--json']), {
      args: ['jest', '--json'],
      nodeArgs: ['--stack-size=900'],
    })
    const inexact = await fixtureOf({ run: { capture: ['exitCode'] } }, '')
    const { args, nodeArgs } = replayCommand(inexact, '/root', ['-t', 'x'])
    assert.deepEqual(args, [
      'jest',
      '--config=/root/jest.config.json',
      '--ci',
      '-t',
      'x',
      '--json',
      `--outputFile=${RESULTS}`,
    ])
    assert.deepEqual(nodeArgs, [])
  })
})

describe('rawJson', () => {
  it('throws for a file that was never read, so a missing results file can’t pass as equal', async () => {
    const fixture = await fixtureOf({ run: EXACT }, '')
    const run = await runFixture(fixture)
    assert.throws(() => run.rawJson(RESULTS), /under run\.exact/)
    // Outside `exact` the recorder's own results file is read.
    const inexact = await runFixture(await fixtureOf({ run: { capture: ['exitCode'] } }, ''))
    assert.ok(inexact.rawJson(RESULTS) !== null)
  })
})

describe('an uncaptured stream', () => {
  it('throws when read, naming the fixture, and a captured one still reads', async () => {
    const run = await runFixture(
      await fixtureOf({ run: { ...EXACT, capture: ['exitCode', 'stderr'] } }, ''),
    )
    assert.throws(() => run.stdout, /inline\/probe: stdout was not captured: capture it/)
    assert.equal(typeof run.stderr, 'string')
    const none = await runFixture(await fixtureOf({ run: EXACT }, ''))
    assert.throws(() => none.stderr, /stderr was not captured: capture it/)
  })
})

describe('json: of an empty stream', () => {
  it('throws naming the fixture and the stream, unless missingJson lists it', async () => {
    // `provino jest` writes its text to stderr, so stdout is empty here.
    const capture = ['exitCode', 'json:stdout']
    await assert.rejects(
      runFixture(await fixtureOf({ run: { ...EXACT, capture } }, '')),
      /inline\/probe: "json:stdout" is empty.*missingJson/,
    )
    const run = await runFixture(
      await fixtureOf({ run: { ...EXACT, capture, missingJson: ['json:stdout'] } }, ''),
    )
    assert.equal(run.json.stdout, null)
  })
})

describe('captures are read as the recorder reads them', () => {
  it('sortStdout: the roots become <root> before the lines are sorted', () => {
    // Sorted first, '/r/c' < '5 a'; as `<root>/c` it sorts after it: the recorder's order wins.
    const text = '5 a\n/r/c'
    assert.equal(recordedStream(text, { capture: [], sortStdout: true }, ['/r']), '5 a\n<root>/c')
  })

  it('sortStdout "json" applies to a file and the roots come first; true leaves a file alone', () => {
    const list = JSON.stringify(['5 a', '/r/c'])
    assert.equal(recordedFile(list, { capture: [], sortStdout: 'json' }, ['/r']), '5 a\n<root>/c')
    assert.equal(recordedFile('b\na', { capture: [], sortStdout: true }, []), 'b\na')
    // As the recorder, a text file under "json" is refused.
    assert.throws(() => recordedFile('b\na', { capture: [], sortStdout: 'json' }, []), /JSON array/)
  })

  it('sortStdout "project" groups lines by tag, an untagged line stays with the line before it', () => {
    const text = '[two] a\nwarning\n[one] b\n[two] c'
    const spec = { capture: [], sortStdout: 'project' } as const
    assert.equal(recordedStream(text, spec, []), '[one] b\n[two] a\nwarning\n[two] c')
    assert.equal(recordedStream('first\n[two] a\n[one] b', spec, []), 'first\n[one] b\n[two] a')
  })

  it('sortStdout "project-json" sorts a JSON array by projectName, keeping each project’s order', () => {
    const entry = (projectName: string, name: string) => ({ name, projectName })
    const list = [entry('two', 'x'), entry('one', 'y'), entry('two', 'a'), entry('one', 'b')]
    const spec = { capture: [], sortStdout: 'project-json' } as const
    const text = JSON.stringify(list, null, 2)
    const expected = JSON.stringify([list[1], list[3], list[0], list[2]], null, 2)
    assert.equal(recordedStream(text, spec, []), expected)
    assert.equal(recordedStream('', spec, []), '')
  })

  it("the recorder's sortedByProject and sortedByProjectJson give what recorded.ts's copies give", async () => {
    const { observedOf } = (await import(
      new URL('../../harness/src/record.ts', import.meta.url).href
    )) as {
      readonly observedOf: (
        spec: { capture: string[]; sortStdout: 'project' | 'project-json' },
        result: { exitCode: number; stdout: string; stderr: string },
        files: Record<string, string>,
        normalize: (text: string) => string,
        source: string,
      ) => { readonly stdout: string }
    }
    const recorded = (sortStdout: 'project' | 'project-json', stdout: string): string =>
      observedOf(
        { capture: ['stdout'], sortStdout },
        { exitCode: 0, stdout, stderr: '' },
        {},
        (text) => text,
        'fixture.json',
      ).stdout
    const tagged = 'lead\n[b] 2\nnote\n[a] 1\n[b] 1\n[] 0\nnote 2\n[a] 2'
    assert.equal(recorded('project', tagged), sortedByProject(tagged.split('\n')).join('\n'))
    const json = JSON.stringify(
      [
        { projectName: 'b', n: 1 },
        { n: 0 },
        { projectName: 'a', n: 2 },
        { projectName: 'b', n: 3 },
      ],
      null,
      2,
    )
    assert.equal(recorded('project-json', json), sortedByProjectJson(json.split('\n')).join('\n'))
  })

  it("a stream goes through the recorder's normalizer before keepLines; run.raw only roots it", () => {
    // What `jest-extended-all` and `jest-when` print: a code frame (which keepLines would keep, as
    // its lines start with spaces) and a stack, which the recorder's normalizer reduced first.
    const text = [
      '  ● values › fails toBeOneOf',
      '    Received:',
      '      4',
      "      12 |   it('fails toBeOneOf', () => {",
      '    > 13 |     expect(4).toBeOneOf([1, 2, 3])',
      '         |               ^',
      '      14 |   })',
      '',
      '      at Object.toBeOneOf (/r/values.test.ts:13:15)',
    ].join('\n')
    const spec = { capture: [], keepLines: '^ +' }
    // The normalizer also trims the text (the first line's indent) and ends it with the user frame.
    assert.equal(recordedStream(text, spec, ['/r']), '    Received:\n      4')
    assert.equal(
      recordedStream(text, { ...spec, raw: true }, ['/r']).split('\n').length,
      8,
      'raw: every line keepLines keeps, the frame rooted',
    )
  })
})

describe('assertMatchesGolden compares as recorded', () => {
  const run = (testResults: readonly Json[], golden: readonly Json[]): RecordedRun => {
    const fixture: RecordedFixture = {
      id: 'inline/order',
      dir: '/none',
      manifest: { description: 'x', run: { capture: ['json:out.json'] } },
      golden: { files: [], observed: { json: { 'out.json': { testResults: golden } } } },
    }
    return {
      fixture,
      code: 0,
      stdout: '',
      stderr: '',
      transforms: [],
      raw: { stdout: '', stderr: '' },
      files: {},
      json: { 'out.json': { testResults } },
      rawJson: () => null,
    }
  }

  it('does not reorder either side', () => {
    const a = { name: 'a' }
    const b = { name: 'b' }
    assertMatchesGolden('inline/order', run([a, b], [a, b]))
    assert.throws(() => assertMatchesGolden('inline/order', run([b, a], [a, b])))
  })
})
