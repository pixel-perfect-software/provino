import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Fixture, FixtureManifest } from '../fixture.ts'

/**
 * The APIs whose result depends on how long something takes or what time it is. A recording that
 * uses one runs beside other recordings only if its timing is not part of what it records, which a
 * scan can't know: it runs alone (a loaded machine moves a 50 ms timer past its neighbours').
 */
const TIMING_API =
  /\b(?:setTimeout|setInterval|setImmediate|requestAnimationFrame|hrtime|testTimeout|hookTimeout|teardownTimeout)\b|\b(?:Date|performance)\.now\b|\bnew Date\(|\btimeout\s*:|\bsleep\s*\(|\bAtomics\.wait\b/

/**
 * Why a fixture is recorded alone, or `undefined` when it may share the machine: its `serial`
 * override, a `watch` or `scm` field (a real terminal and file watching, git), or a timing API
 * in the manifest or in any of `texts` (the fixture's files).
 */
export function serialReason(
  manifest: FixtureManifest,
  texts: readonly string[],
): string | undefined {
  if (manifest.serial !== undefined) return `serial: ${manifest.serial}`
  if (manifest.watch !== undefined) return 'watch session'
  if (manifest.scm !== undefined) return 'git repository'
  const hit = [JSON.stringify(manifest), ...texts].find((text) => TIMING_API.test(text))
  return hit === undefined ? undefined : 'timing API'
}

/** `serialReason` for a fixture on disk. */
export async function fixtureSerialReason(fixture: Fixture): Promise<string | undefined> {
  const early = serialReason(fixture.manifest, [])
  if (early !== undefined) return early
  const texts = await Promise.all(
    fixture.files.map((file) => readFile(path.join(fixture.dir, file), 'utf8')),
  )
  return serialReason(fixture.manifest, texts)
}
