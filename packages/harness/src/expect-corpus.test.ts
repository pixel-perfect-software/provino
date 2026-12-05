// B08's corpus check (T7.5): every `fixtures/expect/messages` fixture, run through `@provino/core`
// with the Jest dialect's `expect`, gives the Jest golden's tests: status, each failure's name,
// message, matcher and user frame (normalized by the same rules as the golden), and the
// passing-assertion count. Brief 8's "100% of the Jest message goldens match". The golden's
// `matcher` field is Jest's `failureDetails[i].matcherResult.name`; the run's is the same field of
// the `SerializedError.matcherResult` core now carries.
//
// Jest's `toThrow` prints a thrown error's stack with paths relative to `process.cwd()`, which
// was the fixture's directory when it was recorded, so each fixture runs from its directory.
import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, test } from 'node:test'
import { vitestPolicy } from '@provino/dialect-vitest'
import { resolvePolicy } from '@provino/policy'
import { expectCorpusProblems } from './expect-corpus/compare.ts'
import { declaredKeys, undeclared } from './expect-corpus/declared.ts'
import {
  defaultFixturesRoot,
  type Fixture,
  type FixtureProfile,
  findFixtures,
  notCheckedOnNodeReason,
  readFixture,
} from './fixture.ts'
import { corePolicyFor } from './runtime-corpus/profiles.ts'

const vitestExpectPolicy = resolvePolicy(vitestPolicy).expect
const root = path.join(defaultFixturesRoot(), 'expect', 'messages')
const dirs = await findFixtures(root)
const fixtures = await Promise.all(dirs.map((dir) => readFixture(dir)))

test('the message corpus is there', () => {
  assert.ok(dirs.length >= 10, `expected the B08 corpus under ${root}, found ${dirs.length}`)
})

/** A golden whose text the Node major changes is checked only on the majors its `nodeMajors` lists. */
function skipOn(fixture: Fixture, profile: FixtureProfile): string | false {
  const reason = notCheckedOnNodeReason(fixture.manifest, profile)
  return reason === false ? false : `the ${profile} golden is ${reason}`
}

const seen = new Set<string>()

for (const fixture of fixtures) {
  describe(fixture.id, () => {
    test('jest', { skip: skipOn(fixture, 'jest') }, async () => {
      const problems = undeclared(
        `${fixture.id} (jest)`,
        await expectCorpusProblems(fixture, corePolicyFor.jest),
        seen,
      )
      assert.deepEqual(problems, [], `${problems.length} tests differ`)
    })
    // T7.6: the Vitest dialect's own table, under its `expect` slice, with `vi` for the spies.
    test('vitest', { skip: skipOn(fixture, 'vitest') }, async () => {
      const problems = undeclared(
        `${fixture.id} (vitest)`,
        await expectCorpusProblems(
          fixture,
          corePolicyFor.vitest,
          { expectPolicy: vitestExpectPolicy, facade: 'vi', importQuery: 'vitest' },
          'vitest',
        ),
        seen,
      )
      assert.deepEqual(problems, [], `${problems.length} tests differ`)
    })
  })
}

// node:test runs a file's top-level tests in order, so this one runs after every fixture's.
test('every declared difference was used', () => {
  assert.deepEqual(
    declaredKeys().filter((key) => !seen.has(key)),
    [],
  )
})
