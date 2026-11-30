import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { HarnessError } from '../errors.ts'
import type { Fixture, FixtureManifest } from '../fixture.ts'

/** Why a fixture is recorded alone. */
export type SerialCategory = 'watch' | 'scm' | 'timing'

const TIMING_TOKENS =
  /\b(?:setTimeout|setInterval|setImmediate|requestAnimationFrame|hrtime|testTimeout|hookTimeout|teardownTimeout|retryTimes|slowTestThreshold)\b|\b(?:Date|performance)\.now\b|\bnew Date\(|\btimeout\s*:|\bsleep\s*\(|\bAtomics\.wait\b/

// A test or hook given a numeric timeout: `it('x', fn, 50)`. It over-selects (any call of those
// names that ends in a number), which only costs a serial slot.
const TIMEOUT_ARGUMENT = /\b(?:test|it|beforeEach|afterEach|beforeAll|afterAll)\b[^\n]*,\s*\d+\s*\)/

/**
 * The APIs whose result depends on how long something takes or what time it is. A recording that
 * uses one runs beside other recordings only if its timing is not part of what it records, which a
 * scan can't know: it runs alone (a loaded machine moves a 50 ms timer past its neighbours'). A
 * scan can over-select and never under-select, so add a token here rather than a per-fixture key.
 */
const TIMING_API = new RegExp(`${TIMING_TOKENS.source}|${TIMEOUT_ARGUMENT.source}`)

/**
 * Why a fixture is recorded alone, or `undefined` when it may share the machine: a `watch` field
 * (a real terminal and file watching), an `scm` field (git), or a timing API (`TIMING_API`) in the
 * manifest or in any of `texts` (the fixture's files).
 */
export function serialReason(
  manifest: FixtureManifest,
  texts: readonly string[],
): SerialCategory | undefined {
  if (manifest.watch !== undefined) return 'watch'
  if (manifest.scm !== undefined) return 'scm'
  return [JSON.stringify(manifest), ...texts].some((text) => TIMING_API.test(text))
    ? 'timing'
    : undefined
}

/** `serialReason` for a fixture on disk; a file it lists that can't be read is a `HarnessError`. */
export async function fixtureSerialReason(fixture: Fixture): Promise<SerialCategory | undefined> {
  const early = serialReason(fixture.manifest, [])
  if (early !== undefined) return early
  const texts = await Promise.all(
    fixture.files.map(async (file) => {
      try {
        return await readFile(path.join(fixture.dir, file), 'utf8')
      } catch (cause) {
        throw new HarnessError(
          'HARNESS_FIXTURE_NOT_FOUND',
          `fixture ${fixture.id}: cannot read ${file}`,
          { path: path.join(fixture.dir, file), cause },
        )
      }
    }),
  )
  return serialReason(fixture.manifest, texts)
}
