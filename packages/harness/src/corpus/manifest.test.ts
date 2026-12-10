// T12.9: the committed manifest pins all 33 F5 repositories, and the parser refuses what the brief
// says it refuses. No network: the pins' truth is `corpus pin` and `corpus fetch --verify-only`.
import assert from 'node:assert/strict'
import { test } from 'provino'
import { HarnessError } from '../errors.ts'
import {
  type CorpusManifest,
  parseCorpusManifest,
  readCorpusManifest,
  selectRepos,
  selectSubjects,
} from './manifest.ts'

const R6_REPO_IDS = ['jest-extended', 'react-hook-form', 'mobx', 'swr', 'styled-components']

const PILOT = [
  'react-hook-form',
  'mobx',
  'styled-components',
  'swr',
  'jest-extended',
  'tanstack-query',
  'nest',
  'zustand',
]

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> }
type Draft = Mutable<CorpusManifest>

function rejects(text: string, pattern: RegExp): void {
  assert.throws(
    () => parseCorpusManifest(text, 'manifest.json'),
    (error) =>
      error instanceof HarnessError &&
      error.code === 'HARNESS_CORPUS_MANIFEST_INVALID' &&
      pattern.test(error.message),
  )
}

/** The committed manifest, changed by `change` on a copy, as text. */
async function edited(change: (draft: Draft) => void): Promise<string> {
  const draft = structuredClone(await readCorpusManifest()) as Draft
  change(draft)
  return JSON.stringify(draft)
}

function repoOf(draft: Draft, id: string): Draft['repos'][number] {
  const repo = draft.repos.find((candidate) => candidate.id === id)
  if (repo === undefined) throw new Error(`no ${id} in the manifest`)
  return repo
}

function subjectOf(draft: Draft, id: string): Draft['repos'][number]['subjects'][number] {
  const subject = repoOf(draft, id).subjects[0]
  if (subject === undefined) throw new Error(`${id} has no subject`)
  return subject
}

test('the manifest pins all 33 F5 repositories, each with a full SHA and a tarball hash', async () => {
  const manifest = await readCorpusManifest()
  assert.equal(manifest.repos.length, 33)
  for (const repo of manifest.repos) {
    assert.match(repo.sha, /^[0-9a-f]{40}$/, repo.id)
    assert.ok(repo.sha.startsWith(repo.f5Sha), repo.id)
    assert.match(repo.tarballSha256, /^[0-9a-f]{64}$/, repo.id)
    assert.equal(repo.licence, 'MIT', repo.id)
    assert.ok(repo.subjects.length > 0, repo.id)
  }
  assert.equal(new Set(manifest.repos.map((repo) => repo.id)).size, 33)
  const subjects = manifest.repos.flatMap((repo) => repo.subjects.map((subject) => subject.id))
  assert.equal(new Set(subjects).size, subjects.length, 'subject ids are unique')
})

test('a repository run through nx, turbo or lerna has one subject per package its script covers (D56: no cap)', async () => {
  const manifest = await readCorpusManifest()
  const counts = (id: string) => {
    const repo = manifest.repos.find((candidate) => candidate.id === id)
    if (repo === undefined) throw new Error(`no repo ${id}`)
    return {
      vitest: repo.subjects.filter((subject) => subject.runner === 'vitest').length,
      jest: repo.subjects.filter((subject) => subject.runner === 'jest').length,
    }
  }
  assert.deepEqual(counts('nx'), { vitest: 41, jest: 9 })
  // test:lib in 26 packages (vue-query runs it once, as Vue 3).
  assert.deepEqual(counts('tanstack-query'), { vitest: 26, jest: 0 })
  assert.deepEqual(counts('typescript-eslint'), { vitest: 14, jest: 0 })
  for (const repo of manifest.repos) {
    for (const skipped of repo.skipped ?? []) {
      assert.doesNotMatch(
        skipped.reason,
        /\bcap(ped|s)?\b|more packages/,
        `${repo.id}: ${skipped.path}`,
      )
    }
  }
})

test('a subject whose script passes --color=true runs in colour', async () => {
  const manifest = await readCorpusManifest()
  const subject = manifest.repos.find((repo) => repo.id === 'jest-extended')?.subjects[0]
  assert.ok(subject?.argv.includes('--color=true'))
  assert.equal(subject?.env.FORCE_COLOR, '1')
})

test('managerOnPath is an opt-in boolean, set on the one subject whose tests call its manager by name', async () => {
  const manifest = await readCorpusManifest()
  const withIt = manifest.repos.flatMap((repo) =>
    repo.subjects.filter((subject) => subject.managerOnPath === true).map((subject) => subject.id),
  )
  assert.deepEqual(withIt, ['react-router'])
  const text = await edited((draft) => {
    Object.assign(subjectOf(draft, 'react-router'), { managerOnPath: 'yes' })
  })
  rejects(text, /managerOnPath.*true or false/)
  const off = await edited((draft) => {
    Object.assign(subjectOf(draft, 'react-router'), { managerOnPath: false })
  })
  assert.equal(parseCorpusManifest(off, 'manifest.json').repos.length > 0, true)
})

test('referenceCountsAssertions is an opt-out boolean, false on the two subjects whose runner reports no assertion counts', async () => {
  const manifest = await readCorpusManifest()
  const without = manifest.repos.flatMap((repo) =>
    repo.subjects
      .filter((subject) => subject.referenceCountsAssertions === false)
      .map((subject) => subject.id),
  )
  assert.deepEqual(without.toSorted(), ['babel', 'prettier'])
  const text = await edited((draft) => {
    Object.assign(subjectOf(draft, 'prettier'), { referenceCountsAssertions: 'no' })
  })
  rejects(text, /referenceCountsAssertions.*true or false/)
  const on = await edited((draft) => {
    Object.assign(subjectOf(draft, 'prettier'), { referenceCountsAssertions: true })
  })
  const parsed = parseCorpusManifest(on, 'manifest.json')
  const prettier = parsed.repos.find((repo) => repo.id === 'prettier')?.subjects[0]
  assert.equal(
    prettier?.referenceCountsAssertions,
    undefined,
    'true is the default and is not kept',
  )
})

test('the jest subject runs in colour and the babel subject builds like the CI build job', async () => {
  const manifest = await readCorpusManifest()
  const jest = manifest.repos.find((repo) => repo.id === 'jest')?.subjects[0]
  assert.ok(jest?.argv.includes('--color'))
  assert.equal(jest?.env.FORCE_COLOR, '1')
  assert.ok(
    jest?.argv.some((arg) => /^--seed=-?\d+$/.test(arg)),
    'a fixed seed, so the property tests draw the same inputs in every run',
  )
  const babel = manifest.repos.find((repo) => repo.id === 'babel')?.subjects[0]
  assert.equal(babel?.env.BABEL_ENV, 'test')
  assert.equal(babel?.env.TEST_FUZZ, 'true')
  const steps = babel?.prepare?.map((step) => [step.command, ...step.args].join(' ')) ?? []
  assert.equal(steps[0], 'yarn --version', 'a yarn step puts the shim on PATH for the others')
  const build = 'env BABEL_ENV=test-legacy BABEL_9_BREAKING=false STRIP_BABEL_VERSION_FLAG=true'
  assert.deepEqual(steps.slice(1), [
    `${build} make bundle-babel-parser-dts`,
    `${build} yarn gulp build-dev`,
    `${build} make build-flow-typings`,
    `${build} make build-dist`,
    `${build} make build-standalone`,
  ])
})

test('the pilot is the 8 repositories D4 and D40 name', async () => {
  const manifest = await readCorpusManifest()
  assert.deepEqual(
    selectRepos(manifest, { kind: 'pilot' })
      .map((repo) => repo.id)
      .toSorted(),
    PILOT.toSorted(),
  )
})

test('R6 measures the 5 Jest repositories, each by exactly one subject, styled-components on main', async () => {
  const manifest = await readCorpusManifest()
  const measured = manifest.repos.filter((repo) => repo.subjects.some((subject) => subject.r6))
  assert.deepEqual(measured.map((repo) => repo.id).toSorted(), R6_REPO_IDS.toSorted())
  for (const repo of measured) {
    assert.equal(repo.subjects.filter((subject) => subject.r6).length, 1, repo.id)
    assert.ok(
      repo.subjects.every((subject) => subject.runner === 'jest'),
      `${repo.id} is a Jest repository`,
    )
  }
  const styled = manifest.repos.find((repo) => repo.id === 'styled-components')
  assert.deepEqual(
    styled?.subjects.map((subject) => [subject.id, subject.r6]),
    [
      ['styled-components', true],
      ['styled-components-native', false],
    ],
  )
  assert.ok(styled?.subjects[1]?.argv.includes('--forceExit'))
  // --forceExit is built (T9.10, B21a): provino jest no longer refuses it, so the subject lists no refusal.
  assert.equal(styled?.subjects[1]?.provinoRefuses, undefined)
})

test('every package manager is pinned to an exact version, so no install falls back to a default', async () => {
  const manifest = await readCorpusManifest()
  for (const repo of manifest.repos) assert.match(repo.install.version, /^\d+\.\d+\.\d+$/, repo.id)
  rejects(
    await edited((draft) => {
      delete (repoOf(draft, 'mobx').install as { version?: string }).version
    }),
    /install\.version must be a non-empty string/,
  )
  rejects(
    await edited((draft) => {
      repoOf(draft, 'mobx').install.version = 'latest'
    }),
    /install\.version must be the package manager's exact version/,
  )
})

test('provinoRefuses is what provino jest itself refuses on the subject, by the parser', async () => {
  // No flag is refused by name any more (--watch and --watchAll were the last, B23c Phase 8), so
  // the parser lists none, and an entry naming one is wrong.
  rejects(
    await edited((draft) => {
      const subject = subjectOf(draft, 'mobx')
      subject.argv.push('--watchAll')
      subject.provinoRefuses = [{ flag: '--watchAll', reason: 'no watch mode yet' }]
    }),
    /lists --watchAll, which provino jest does not refuse for this argv/,
  )
  rejects(
    await edited((draft) => {
      subjectOf(draft, 'mobx').argv.push('--maxWorkers=2')
      subjectOf(draft, 'mobx').provinoRefuses = [{ flag: '--maxWorkers', reason: 'it is read' }]
    }),
    /lists --maxWorkers, which provino jest does not refuse for this argv/,
  )
})

test('the pilot repositories commit a lockfile their own package manager can freeze', async () => {
  const manifest = await readCorpusManifest()
  for (const repo of selectRepos(manifest, { kind: 'pilot' })) {
    assert.ok(repo.install.lockfile, repo.id)
  }
  const names = Object.fromEntries(manifest.repos.map((repo) => [repo.id, repo.install.name]))
  assert.equal(names['jest-extended'], 'yarn')
  assert.equal(names.mobx, 'npm')
  assert.equal(names.nest, 'npm')
  assert.equal(names.swr, 'pnpm')
})

test('a repository id selects all its subjects, a subject id only itself', async () => {
  const manifest = await readCorpusManifest()
  assert.deepEqual(
    selectSubjects(manifest, { kind: 'ids', ids: ['styled-components'] }).map((s) => s.subject.id),
    ['styled-components', 'styled-components-native'],
  )
  assert.deepEqual(
    selectSubjects(manifest, { kind: 'ids', ids: ['styled-components-native'] }).map(
      (s) => s.subject.id,
    ),
    ['styled-components-native'],
  )
  assert.throws(() => selectRepos(manifest, { kind: 'ids', ids: ['nope'] }), /no corpus repository/)
})

test('evidence commands select as run does: a subject-only id one subject, a repository id all its subjects', async () => {
  const manifest = await readCorpusManifest()
  const ids = (id: string) =>
    selectSubjects(manifest, { kind: 'ids', ids: [id] }).map((s) => s.subject.id)
  assert.deepEqual(ids('styled-components'), ['styled-components', 'styled-components-native'])
  assert.deepEqual(ids('styled-components-native'), ['styled-components-native'])
  assert.deepEqual(ids('nx-eslint-rules'), ['nx-eslint-rules'])
  assert.deepEqual(ids('nx').length > 1, true, 'a repository id takes all its subjects')
  assert.deepEqual(ids('jest-extended'), ['jest-extended'])
  assert.throws(() => ids('nope'), /no corpus repository/)
})

test('the parser refuses a short SHA, a non-MIT licence and a duplicate id', async () => {
  rejects(
    await edited((draft) => {
      const repo = repoOf(draft, 'jest')
      repo.sha = repo.sha.slice(0, 7)
    }),
    /full 40-character/,
  )
  rejects(
    await edited((draft) => {
      repoOf(draft, 'jest').licence = 'GPL' as 'MIT'
    }),
    /MIT/,
  )
  rejects(
    await edited((draft) => {
      repoOf(draft, 'react').id = 'jest'
    }),
    /two repositories with id/,
  )
  rejects(
    await edited((draft) => {
      repoOf(draft, 'jest').sha = '0'.repeat(40)
    }),
    /does not start with F5's/,
  )
})

test('the parser refuses an argv the harness cannot use', async () => {
  rejects(
    await edited((draft) => {
      subjectOf(draft, 'swr').argv = []
    }),
    /must have --ci/,
  )
  rejects(
    await edited((draft) => {
      subjectOf(draft, 'swr').argv.push('--json')
    }),
    /--json/,
  )
  rejects(
    await edited((draft) => {
      subjectOf(draft, 'zustand').argv = ['--silent']
    }),
    /--silent/,
  )
  rejects(
    await edited((draft) => {
      subjectOf(draft, 'zustand').argv = ['--reporter=dot']
    }),
    /--reporter/,
  )
})

test('the parser wants exactly 5 repositories with an r6 subject, one subject each', async () => {
  rejects(
    await edited((draft) => {
      subjectOf(draft, 'nest').r6 = true
    }),
    /exactly 5 repositories with an r6 subject.*has 6/,
  )
  rejects(
    await edited((draft) => {
      subjectOf(draft, 'swr').r6 = false
    }),
    /exactly 5 repositories with an r6 subject.*has 4/,
  )
  rejects(
    await edited((draft) => {
      const second = repoOf(draft, 'styled-components').subjects[1]
      if (second === undefined) throw new Error('no second subject')
      second.r6 = true
    }),
    /exactly one subject with r6/,
  )
})

test('the parser refuses a path that leaves the repository', async () => {
  rejects(
    await edited((draft) => {
      subjectOf(draft, 'swr').cwd = '../elsewhere'
    }),
    /relative POSIX path/,
  )
  rejects(
    await edited((draft) => {
      repoOf(draft, 'swr').install.lockfile = '/etc/passwd'
    }),
    /relative POSIX path/,
  )
})

test('an unknown key is refused, so a typo cannot silently drop a field', async () => {
  const draft = structuredClone(await readCorpusManifest()) as Draft
  const typo = { ...repoOf(draft, 'swr'), subjectz: [] }
  const text = JSON.stringify({
    ...draft,
    repos: draft.repos.map((repo) => (repo.id === 'swr' ? typo : repo)),
  })
  rejects(text, /unknown key "subjectz"/)
})

const SHA256 = 'a'.repeat(64)

function withOverlay(draft: Draft): void {
  repoOf(draft, 'testing-library-dom').install = {
    name: 'npm',
    version: '11.19.1',
    lockfile: 'package-lock.json',
    overlay: { before: '2026-09-13T18:04:38Z', sha256: SHA256 },
  }
}

test('the parser reads an overlay and checks no file: the parser is pure', async () => {
  const manifest = parseCorpusManifest(await edited(withOverlay), 'manifest.json')
  assert.deepEqual(
    selectRepos(manifest, { kind: 'ids', ids: ['testing-library-dom'] })[0]?.install.overlay,
    { before: '2026-09-13T18:04:38Z', sha256: SHA256 },
  )
})

test('the parser refuses an overlay without a lockfile name, with a bad date, or for a manager but npm', async () => {
  rejects(
    await edited((draft) => {
      repoOf(draft, 'testing-library-dom').install = {
        name: 'npm',
        version: '11.19.1',
        overlay: { before: '2026-09-13T18:04:38Z', sha256: SHA256 },
      }
    }),
    /overlay.*needs install.lockfile/,
  )
  rejects(
    await edited((draft) => {
      withOverlay(draft)
      repoOf(draft, 'testing-library-dom').install.overlay = { before: 'yesterday', sha256: SHA256 }
    }),
    /before.*a UTC date-time/,
  )
  rejects(
    await edited((draft) => {
      withOverlay(draft)
      repoOf(draft, 'testing-library-dom').install.name = 'pnpm'
    }),
    /overlay is for npm/,
  )
  rejects(
    await edited((draft) => {
      withOverlay(draft)
      repoOf(draft, 'testing-library-dom').install.overlay = {
        before: '2026-09-13T18:04:38Z',
        sha256: 'abc',
      }
    }),
    /sha256.*a sha256/,
  )
})

test('titleMasks: a subject takes a file and a pattern, and the parsed manifest keeps them', async () => {
  const mask = { file: 'test/a.test.js', pattern: '(?<=fuzzy )\\[[0-9,]*\\]' }
  const text = await edited((draft) => {
    subjectOf(draft, 'swr').titleMasks = [mask]
  })
  const parsed = parseCorpusManifest(text, 'manifest.json')
  const subject = parsed.repos.find((repo) => repo.id === 'swr')?.subjects[0]
  assert.deepEqual(subject?.titleMasks, [mask])
})

test('titleMasks: a pattern that does not compile, matches nothing but the empty string, a flags field or a typo is refused', async () => {
  const withMask = (mask: object) =>
    edited((draft) => {
      Object.assign(subjectOf(draft, 'swr'), { titleMasks: [mask] })
    })
  rejects(
    await withMask({ file: 'a.test.js', pattern: '(' }),
    /pattern is not a regular expression/,
  )
  rejects(await withMask({ file: 'a.test.js', pattern: 'x*' }), /must not match the empty string/)
  rejects(await withMask({ file: 'a.test.js', pattern: 'x', flags: 'g' }), /unknown key "flags"/)
  rejects(await withMask({ file: 'a.test.js', patern: 'x' }), /unknown key "patern"/)
  rejects(await withMask({ file: '', pattern: 'x' }), /file must be a non-empty string/)
  rejects(
    await withMask({ file: '/abs.test.js', pattern: 'x' }),
    /file must be a relative POSIX path/,
  )
})
