import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { HarnessError } from '../errors.ts'

/**
 * Gives each test file the time a `before` entry's `timings` names in Jest's perf cache (the
 * `perf-cache-*` file `@jest/test-sequencer`'s `cacheResults` writes into the cache directory
 * after a run), so the captured run reads exact times: Jest's own `[status, ms]` entry with status
 * 1 (passed), and `null` removes the file's entry, so the next run has no history for it. Every
 * file the cache holds must have a time and every time must name a file the cache holds
 * (`HARNESS_FIXTURE_BAD_BEFORE`); a cache directory without exactly one perf cache is
 * `HARNESS_RUN_INCOMPLETE`. A key is the test's absolute path, read here relative to whichever of
 * `roots` (the work directory and its real path) it is under.
 * @internal
 */
export async function seedPerfCache(
  cacheDirectory: string,
  timings: Readonly<Record<string, number | null>>,
  roots: readonly string[],
  label: string,
): Promise<void> {
  const names = await readdir(cacheDirectory).catch((): string[] => [])
  const caches = names.filter((name) => name.startsWith('perf-cache-'))
  if (caches.length !== 1) {
    throw new HarnessError(
      'HARNESS_RUN_INCOMPLETE',
      `${label}: expected one perf cache in ${cacheDirectory}, found ${caches.length}`,
    )
  }
  const file = path.join(cacheDirectory, caches[0] ?? '')
  const cache = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>
  const bad = (reason: string): HarnessError =>
    new HarnessError('HARNESS_FIXTURE_BAD_BEFORE', `${label}: "timings" ${reason}`)
  const seen = new Set<string>()
  const seeded: Record<string, readonly [number, number]> = {}
  for (const testPath of Object.keys(cache)) {
    const root = roots.find((candidate) => testPath.startsWith(candidate + path.sep))
    const relative =
      root === undefined ? testPath : path.relative(root, testPath).split(path.sep).join('/')
    const time = timings[relative]
    if (time === undefined) throw bad(`names no time for ${relative}, which Jest's cache holds`)
    seen.add(relative)
    if (time !== null) seeded[testPath] = [1, time]
  }
  const unknown = Object.keys(timings).filter((name) => !seen.has(name))
  if (unknown.length > 0) {
    throw bad(`names ${unknown.join(', ')}, which Jest's cache does not hold`)
  }
  await writeFile(file, JSON.stringify(seeded))
}
