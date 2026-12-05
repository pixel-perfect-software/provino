// The message corpus's declared differences from the Jest goldens. Each entry pins the exact problem
// line `expectCorpusProblems` gives (the golden's side and Provino's), so it fails when either side
// moves, and `expect-corpus.test.ts` fails on an entry no run used.

/** One declared difference: why, and the problem line it allows. */
export interface ExpectDeclared {
  readonly reason: string
  readonly problem: string
}

/** Declared differences, keyed `<fixture id> (<profile>)`. */
export const EXPECT_DECLARED: Readonly<Record<string, readonly ExpectDeclared[]>> = {
  'expect/messages/extend-and-misuse (jest)': [
    {
      reason:
        "the alias is registered as Jest 29.7 had it, Provino's leniency for a project written for " +
        'Jest 29 (D249, DV242): the assertion passes where Jest 30.5 fails with "is not a function"',
      problem:
        'extend-and-misuse.jest.test.ts::misuse › toBeCalled is not a function in Jest 30#0: want {"status":"failed","errors":[{"name":"TypeError","message":"TypeError: expect(...).toBeCalled is not a function","userFrame":"<root>/extend-and-misuse.jest.test.ts:11:16"}],"passingAssertions":0}\n' +
        '  got {"status":"passed","errors":[],"passingAssertions":1}',
    },
  ],
}

/** The problems no entry of `declared` allows; each allowed one is added to `seen` by its key. */
export function undeclared(
  key: string,
  problems: readonly string[],
  seen: Set<string>,
  declared: Readonly<Record<string, readonly ExpectDeclared[]>> = EXPECT_DECLARED,
): string[] {
  const allowed = new Set((declared[key] ?? []).map((entry) => entry.problem))
  return problems.filter((problem) => {
    if (!allowed.has(problem)) return true
    seen.add(`${key}: ${problem}`)
    return false
  })
}

/** Every declared entry, as `undeclared` records one it allowed. */
export function declaredKeys(
  declared: Readonly<Record<string, readonly ExpectDeclared[]>> = EXPECT_DECLARED,
): string[] {
  return Object.entries(declared).flatMap(([key, entries]) =>
    entries.map((entry) => `${key}: ${entry.problem}`),
  )
}
