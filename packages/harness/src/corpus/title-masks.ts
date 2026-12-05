// A subject's title masks (the manifest's `titleMasks`): a test whose title carries a value that
// changes every run (a random number) has a different id in every run, so `corpus flaky` lists it
// and `self-diff` counts it as excluded. Masking happens when the stored runs are read, never in
// `run.json` or the converter, so runs already on disk need no re-run. Every read of a subject's
// runs (`flaky`, `self-diff`, `gate`, `diff --suite`, the candidate read) goes through
// `readSubjectRun`.
import { readFile } from 'node:fs/promises'
import type { NormalizedFile, NormalizedRun, NormalizedTest } from '@provino/types'
import { pathText } from '../internal/keys.ts'
import { parseNormalizedRun } from '../parse-normalized-run.ts'
import type { CorpusSubject, TitleMask } from './manifest.ts'

/** What a masked title reads as. */
export const MASKED = '<masked>'

/**
 * `run` with each mask applied to its file: every non-empty match of the pattern in each title of each
 * test's path becomes `<masked>`, and the file's `dupIndex` values are counted again over the
 * masked paths, in the order the tests are listed (as the converter counts a duplicate path).
 * `unused` is the masks that matched no title. A run with no mask for a file is returned as it was.
 */
export function applyTitleMasks(
  run: NormalizedRun,
  masks: readonly TitleMask[] | undefined,
): { readonly run: NormalizedRun; readonly unused: readonly TitleMask[] } {
  if (masks === undefined || masks.length === 0) return { run, unused: [] }
  const matched = new Set<TitleMask>()
  const files = run.files.map((file): NormalizedFile => {
    const forFile = masks.filter((mask) => mask.file === file.file)
    if (forFile.length === 0) return file
    const patterns = forFile.map((mask) => ({ mask, regex: new RegExp(mask.pattern, 'g') }))
    const counts = new Map<string, number>()
    const tests = file.tests.map((test): NormalizedTest => {
      const path = test.id.path.map((title) => {
        let masked = title
        for (const { mask, regex } of patterns) {
          // A zero-width match (a lookbehind, `\b`) has nothing to replace: it is neither a
          // replacement nor a use, so a pattern that only ever matches that way is reported unused.
          masked = masked.replace(regex, (found) => {
            if (found === '') return found
            matched.add(mask)
            return MASKED
          })
        }
        return masked
      })
      const key = pathText(path)
      const dupIndex = counts.get(key) ?? 0
      counts.set(key, dupIndex + 1)
      return { ...test, id: { ...test.id, path, dupIndex } }
    })
    return { ...file, tests }
  })
  return { run: { ...run, files }, unused: masks.filter((mask) => !matched.has(mask)) }
}

/** The error text for a mask that matched nothing in reference run 1. */
export function unusedMaskText(subjectId: string, masks: readonly TitleMask[]): string {
  return masks
    .map(
      (mask) =>
        `${subjectId}: titleMasks entry for ${mask.file} with pattern ${mask.pattern} matched no title in the reference run; remove it or fix the pattern`,
    )
    .join('\n')
}

/**
 * Reads and parses a stored run of `subject` and masks its titles; `unused` is the subject's
 * masks that matched no title in it.
 */
export async function readSubjectRun(
  file: string,
  subject: Pick<CorpusSubject, 'titleMasks'>,
): Promise<{ readonly run: NormalizedRun; readonly unused: readonly TitleMask[] }> {
  return applyTitleMasks(parseNormalizedRun(await readFile(file, 'utf8'), file), subject.titleMasks)
}
