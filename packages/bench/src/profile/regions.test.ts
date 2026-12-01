import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'provino'
import { parseRegions } from './phases.ts'
import { loadRegions, readRegions, regionNotes, writeRegions } from './regions.ts'

const dirs: string[] = []
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})
const scratch = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'provino-regions-'))
  dirs.push(dir)
  return dir
}

// The head of a real built chunk (`packages/provino/dist/shared.js`), copied after `pnpm build`.
// If a bundler upgrade changes the comment format, this finds no region and the profile's
// placement of built frames would silently fall back to chunk names.
const BUILT_CHUNK_HEAD = `import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import process$1 from "node:process";
import { Buffer as Buffer$1 } from "node:buffer";

// ../policy/src/errors.ts
/**
* An error from \`@provino/policy\`. \`path\` is the policy key it concerns (\`core.hookOrder\`), when
* there is one.
* @public
*/
var PolicyError = class extends Error {
	name = "PolicyError";
};

// ../policy/src/behaviour-loader.ts
const defaultImporter = (specifier) => isAbsolute(specifier) ? import(pathToFileURL(specifier).href) : import(specifier);
`

test("the bundler's region comment format is still the one phases.ts reads", () => {
  const regions = parseRegions(BUILT_CHUNK_HEAD)
  expect(regions.length).toBeGreaterThan(0)
  expect(regions.map((region) => region.source)).toEqual([
    'policy/src/errors.ts',
    'policy/src/behaviour-loader.ts',
  ])
})

test('a node_modules region is read as its path', () => {
  expect(parseRegions('x\n// node_modules/.pnpm/a@1/node_modules/a/index.js\ny')).toEqual([
    { line: 1, source: 'node_modules/.pnpm/a@1/node_modules/a/index.js' },
  ])
})

test('the map round-trips through regions.json, and a directory without one has none', async () => {
  const root = await scratch()
  await mkdir(join(root, 'worker'))
  await writeFile(join(root, 'shared.js'), BUILT_CHUNK_HEAD)
  await writeFile(join(root, 'worker/main.js'), 'const x = 1\n')
  const regions = await readRegions(root)
  expect([...regions.keys()]).toEqual(['shared.js', 'worker/main.js'])
  const out = await scratch()
  expect(await loadRegions(out)).toBeUndefined()
  await writeRegions(out, regions)
  const saved = await loadRegions(out)
  expect(saved?.get('shared.js')).toEqual(regions.get('shared.js'))
  expect(saved?.has('worker/main.js')).toBe(false)
  await writeFile(join(out, 'regions.json'), '{"a.js": [["x", 1]]}')
  expect(await loadRegions(out)).toBeUndefined()
})

test('the notes say when there is no saved map and when a multi-package chunk has no regions', () => {
  expect(regionNotes(undefined)[0]).toContain('no saved region map')
  const full = new Map([
    ['shared.js', parseRegions(BUILT_CHUNK_HEAD)],
    ['loading.js', parseRegions(BUILT_CHUNK_HEAD)],
  ])
  expect(regionNotes(full)).toEqual([])
  const notes = regionNotes(new Map([['shared.js', parseRegions(BUILT_CHUNK_HEAD)]]))
  expect(notes).toHaveLength(1)
  expect(notes[0]).toContain('loading.js')
})
