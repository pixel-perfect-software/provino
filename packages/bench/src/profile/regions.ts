import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  chunksWithoutRegions,
  LOADING_RULES,
  parseRegions,
  type Region,
  type RegionMap,
} from './phases.ts'

/**
 * The file beside `summary.json` that holds the region map a built profile was taken against.
 * @public
 */
export const REGIONS_FILE = 'regions.json'

/**
 * Every `.js` chunk of a `dist` directory (outside any `node_modules`) with the regions its
 * bundler comments name, keyed by the chunk's path inside `root`.
 * @public
 */
export async function readRegions(root: string): Promise<RegionMap> {
  const regions = new Map<string, readonly Region[]>()
  const names = await readdir(root, { recursive: true })
  for (const name of names.filter((entry) => entry.endsWith('.js')).sort()) {
    if (name.split('/').includes('node_modules')) continue
    regions.set(name, parseRegions(await readFile(join(root, name), 'utf8')))
  }
  return regions
}

/**
 * Writes the map as `{ "<chunk>": [[line, source], …] }`, chunks with no region left out.
 * @public
 */
export async function writeRegions(dir: string, regions: RegionMap): Promise<void> {
  const out: Record<string, (readonly [number, string])[]> = {}
  for (const [chunk, list] of regions) {
    if (list.length > 0) out[chunk] = list.map(({ line, source }) => [line, source] as const)
  }
  await writeFile(join(dir, REGIONS_FILE), `${JSON.stringify(out)}\n`)
}

/**
 * The map a profile directory saved, or `undefined` for one with none (every profile taken before
 * the map was saved) or one that isn't a map.
 * @public
 */
export async function loadRegions(dir: string): Promise<RegionMap | undefined> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(join(dir, REGIONS_FILE), 'utf8'))
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const regions = new Map<string, readonly Region[]>()
  for (const [chunk, list] of Object.entries(parsed)) {
    if (!Array.isArray(list)) return undefined
    const rows: Region[] = []
    for (const row of list as unknown[]) {
      if (!Array.isArray(row) || typeof row[0] !== 'number' || typeof row[1] !== 'string') {
        return undefined
      }
      rows.push({ line: row[0], source: row[1] })
    }
    regions.set(chunk, rows)
  }
  return regions
}

/**
 * The summary's notes about a region map: one for a chunk that holds several packages and yields
 * no regions (the bundler's comment format may have changed), and one when there is no map.
 * @public
 */
export function regionNotes(regions: RegionMap | undefined): readonly string[] {
  if (regions === undefined) {
    return [
      `no saved region map (${REGIONS_FILE}): built frames are placed by chunk name, not by the bundle's region comments`,
    ]
  }
  return chunksWithoutRegions(regions).map(
    (chunk) =>
      `built chunk ${chunk} yields no region comments (missing, or the bundler's comment format changed): its frames are placed by chunk name`,
  )
}

/**
 * The summary's notes about the loading rows on a packed build (`root`, its `dist`, with its region
 * map): one for each row whose rule matches nothing in it (none of its function names in any
 * chunk, or no region from its source file), so that row's 0 reads as not measured, never as no
 * cost.
 * @public
 */
export async function structuralRuleNotes(
  root: string,
  regions: RegionMap,
): Promise<readonly string[]> {
  const texts = await Promise.all(
    [...regions.keys()].map((chunk) => readFile(join(root, chunk), 'utf8')),
  )
  const sources = [...regions.values()].flat().map((region) => region.source)
  return LOADING_RULES.flatMap(({ row, functions, source }) => {
    const named = functions.some((name) =>
      texts.some((text) => new RegExp(`\\b${name}\\b`).test(text)),
    )
    const placed = source === undefined || sources.some((each) => source.test(each))
    if (named && placed) return []
    const what = named
      ? `no region comment from ${String(source)}`
      : `none of ${functions.join(', ')} by name`
    return [
      `the ${row} row's rule matches nothing in this build (${what}): its rows are not measured, and an absent ${row} row is no reading of its cost`,
    ]
  })
}
