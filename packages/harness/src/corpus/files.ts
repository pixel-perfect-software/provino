// The committed per-subject files: `corpus/<subject>/exclusions.json` and `flaky.json`. They hold
// test keys (a file relative to the repository, and a title path) and rule text, never a machine
// path, so they are public (`assertNoPathLeak` guards the writes).
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ExclusionRule } from '../diff.ts'
import { HarnessError } from '../errors.ts'
import { type FlakyList, parseExclusions, parseFlakyList } from '../exclusions.ts'
import { compareStrings, readIfExists } from '../internal/guards.ts'
import { assertNoPathLeak } from '../internal/recording.ts'
import type { CorpusSubject } from './manifest.ts'
import { harnessPackageDir, repoRoot } from './paths.ts'

/**
 * `packages/harness/corpus/`: the manifest and each subject's committed files.
 * @public
 */
export function defaultCorpusDir(): string {
  return path.join(harnessPackageDir(), 'corpus')
}

/**
 * Where a subject's committed files are.
 * @public
 */
export function subjectFiles(
  subjectId: string,
  corpusDir: string = defaultCorpusDir(),
): { readonly dir: string; readonly exclusions: string; readonly flaky: string } {
  const dir = path.join(corpusDir, subjectId)
  return { dir, exclusions: path.join(dir, 'exclusions.json'), flaky: path.join(dir, 'flaky.json') }
}

/**
 * A subject's exclusion rules, under R2's limits (no calibration: corpus runs never lift them,
 * DECISIONS D30), or none when the subject has no `exclusions.json`.
 * @public
 */
export async function readSubjectExclusions(
  subjectId: string,
  today: string,
  corpusDir?: string,
): Promise<ExclusionRule[]> {
  const file = subjectFiles(subjectId, corpusDir).exclusions
  const text = await readIfExists(file)
  return text === undefined ? [] : parseExclusions(text, file, { today })
}

/**
 * A subject's flaky list, or `undefined` when `flaky.json` has not been generated.
 * @public
 */
export async function readSubjectFlaky(
  subjectId: string,
  corpusDir?: string,
): Promise<FlakyList | undefined> {
  const file = subjectFiles(subjectId, corpusDir).flaky
  const text = await readIfExists(file)
  return text === undefined ? undefined : parseFlakyList(text, file)
}

/**
 * What a comparison under a subject's own rules needs: its exclusion rules (under R2's limits,
 * as of `today`), its flaky keys and the rest of its reference variation (named as `DiffOptions`
 * names them, so they spread into it). A subject with no `flaky.json` is an error, not an empty
 * list, or flaky tests would read as differences and the list's absence would go unnoticed.
 * @public
 */
export async function readSubjectInputs(
  subject: Pick<CorpusSubject, 'id'>,
  today: string,
  corpusDir?: string,
): Promise<{
  readonly exclusions: ExclusionRule[]
  readonly flaky: readonly string[]
  readonly flakyAssertionCounts: readonly string[]
  readonly flakyConsole: Readonly<Record<string, readonly string[]>>
}> {
  const list = await readSubjectFlaky(subject.id, corpusDir)
  if (list === undefined) {
    throw new HarnessError(
      'HARNESS_CORPUS_GATE_INPUT',
      `${subject.id}: no flaky.json; run "corpus flaky ${subject.id}" first`,
    )
  }
  return {
    exclusions: await readSubjectExclusions(subject.id, today, corpusDir),
    flaky: list.keys,
    flakyAssertionCounts: list.assertionCounts,
    flakyConsole: list.console,
  }
}

/** `Array.isArray` does not narrow a readonly array out of a union. */
function isKeyList(value: readonly string[] | object): value is readonly string[] {
  return Array.isArray(value)
}

/**
 * Writes a subject's `flaky.json`: `{ "keys": [...] }`, then `"assertionCounts"` and `"console"`
 * only when they hold anything, so a subject the reference varies on in status alone keeps today's
 * file byte for byte. Keys, files and lines are sorted; 2-space JSON. Refuses text that holds this
 * machine's paths.
 * @public
 */
export async function writeSubjectFlaky(
  subjectId: string,
  flaky: readonly string[] | (Pick<FlakyList, 'keys'> & Partial<FlakyList>),
  options: { readonly workRoot: string; readonly corpusDir?: string },
): Promise<string> {
  const files = subjectFiles(subjectId, options.corpusDir)
  const list: Pick<FlakyList, 'keys'> & Partial<FlakyList> = isKeyList(flaky)
    ? { keys: flaky }
    : flaky
  const sorted = (items: readonly string[]): string[] => items.toSorted(compareStrings)
  const assertionCounts = sorted(list.assertionCounts ?? [])
  const lines = Object.entries(list.console ?? {})
    .filter(([, items]) => items.length > 0)
    .toSorted(([a], [b]) => compareStrings(a, b))
  const value = {
    keys: sorted(list.keys),
    ...(assertionCounts.length === 0 ? {} : { assertionCounts }),
    ...(lines.length === 0
      ? {}
      : { console: Object.fromEntries(lines.map(([file, items]) => [file, sorted(items)])) }),
  }
  const text = `${JSON.stringify(value, null, 2)}\n`
  assertNoPathLeak(text, [options.workRoot, repoRoot(), os.homedir()], files.flaky)
  await mkdir(files.dir, { recursive: true })
  await writeFile(files.flaky, text)
  return files.flaky
}
