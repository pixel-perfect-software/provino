// T12.10's flaky list: a test is flaky when its status is not the same in every reference run of its
// subject (Track 12 R1). A test one run has and another lacks counts, because "missing" is a
// different outcome from any status. D247 adds the reference's other variation, found from the same
// runs: a test whose passing-assertion count differs, and per file a console line whose count does.
// D248 adds a failure whose normalized message or user frame differs.
import type { NormalizedRun } from '@provino/types'
import { fileConsole } from '../diff.ts'
import type { FlakyList } from '../exclusions.ts'
import { compareStrings } from '../internal/guards.ts'
import { testKey } from '../normalize.ts'

const ABSENT = 'absent'

/** For each key, its value in each run (`ABSENT` where a run lacks it). */
function valuesByKey(
  runs: readonly NormalizedRun[],
  each: (run: NormalizedRun, put: (key: string, value: string) => void) => void,
): Map<string, string[]> {
  const values = new Map<string, string[]>()
  runs.forEach((run, index) => {
    each(run, (key, value) => {
      let seen = values.get(key)
      if (seen === undefined) {
        seen = Array.from({ length: runs.length }, () => ABSENT)
        values.set(key, seen)
      }
      seen[index] = value
    })
  })
  return values
}

function differing(values: ReadonlyMap<string, readonly string[]>): string[] {
  return [...values]
    .filter(([, seen]) => new Set(seen).size > 1)
    .map(([key]) => key)
    .toSorted(compareStrings)
}

/**
 * The keys (`file::a › b#0`) of the tests whose status differs between any two of `runs`, sorted
 * in code-point order. With fewer than two runs nothing can differ.
 * @public
 */
export function flakyKeys(runs: readonly NormalizedRun[]): string[] {
  return differing(
    valuesByKey(runs, (run, put) => {
      for (const file of run.files)
        for (const test of file.tests) put(testKey(test.id), test.status)
    }),
  )
}

/**
 * The tests whose passing-assertion count differs between two runs that both have the test (a
 * count one run lacks counts as a value), less the status-flaky ones.
 */
function assertionCountKeys(
  runs: readonly NormalizedRun[],
  statusFlaky: ReadonlySet<string>,
): string[] {
  const counts = valuesByKey(runs, (run, put) => {
    for (const file of run.files) {
      for (const test of file.tests) put(testKey(test.id), String(test.passingAssertions ?? 'none'))
    }
  })
  return differing(
    new Map(
      [...counts]
        .filter(([key]) => !statusFlaky.has(key))
        .map(([key, seen]) => [key, seen.filter((value) => value !== ABSENT)]),
    ),
  )
}

/**
 * The tests whose errors' normalized messages or user frames differ between two runs that both
 * have the test, less the status-flaky ones. Only failed tests carry errors, and a test that is
 * not status-flaky has one status in every run.
 */
function messageKeys(runs: readonly NormalizedRun[], statusFlaky: ReadonlySet<string>): string[] {
  const texts = valuesByKey(runs, (run, put) => {
    for (const file of run.files) {
      for (const test of file.tests) {
        put(
          testKey(test.id),
          JSON.stringify(test.errors.map((error) => [error.message, error.userFrame ?? null])),
        )
      }
    }
  })
  return differing(
    new Map(
      [...texts]
        .filter(([key]) => !statusFlaky.has(key))
        .map(([key, seen]) => [key, seen.filter((value) => value !== ABSENT)]),
    ),
  )
}

/**
 * Per file, the console lines whose count in that file differs between two runs that both have the
 * file, compared as the console diff keys them (`stream: text`, a multiset per file). Files with
 * none are left out; the files and their lines are sorted.
 */
function consoleLineVariation(runs: readonly NormalizedRun[]): Record<string, string[]> {
  const byFile = new Map<string, Map<string, number>[]>()
  for (const run of runs) {
    for (const file of run.files) {
      const counts = new Map<string, number>()
      for (const line of fileConsole(file)) counts.set(line, (counts.get(line) ?? 0) + 1)
      const seen = byFile.get(file.file) ?? []
      seen.push(counts)
      byFile.set(file.file, seen)
    }
  }
  const out: Record<string, string[]> = {}
  for (const file of [...byFile.keys()].toSorted(compareStrings)) {
    const seen = byFile.get(file) ?? []
    const lines = new Set(seen.flatMap((counts) => [...counts.keys()]))
    const varying = [...lines]
      .filter((line) => new Set(seen.map((counts) => counts.get(line) ?? 0)).size > 1)
      .toSorted(compareStrings)
    if (varying.length > 0) out[file] = varying
  }
  return out
}

/**
 * Everything the reference runs vary on (`flaky.json`): the status-flaky keys (`flakyKeys`), the
 * tests whose passing-assertion count differs between runs and are not status-flaky, the failures
 * whose message or user frame differs and are not status-flaky, and per file
 * the console lines whose count differs. All sorted in code-point order.
 * @public
 */
export function flakyList(runs: readonly NormalizedRun[]): FlakyList {
  const keys = flakyKeys(runs)
  const statusFlaky = new Set(keys)
  return {
    keys,
    assertionCounts: assertionCountKeys(runs, statusFlaky),
    messages: messageKeys(runs, statusFlaky),
    console: consoleLineVariation(runs),
  }
}
