// A watch session that collects coverage, in this process: its warm workers outlive a run, so what a
// worker sent once in its life (an Istanbul file's maps) must still be known to the next run.
import assert from 'node:assert/strict'
import type { ResolvedProject } from '@provino/config'
import { createWatchSession } from '@provino/orchestrator'
import { createReporterBus } from '@provino/reporters'
import type { RunSummary, SerializedCoverageConfig } from '@provino/types'
import { afterAll, describe, it } from 'provino'
import { Collect, runtimeProject, trackedProjects } from './support.ts'

const project = trackedProjects(afterAll)

const FILES = {
  'src/pricing.ts': [
    'export function price(quantity: number): number {',
    '  return quantity * 2',
    '}',
    'export function discount(total: number): number {',
    '  return total * 0.9',
    '}',
    '',
  ].join('\n'),
  'a.test.ts': [
    "import { price } from './src/pricing.ts'",
    "test('prices', () => { expect(price(2)).toBe(4) })",
    '',
  ].join('\n'),
}

function withCoverage(dir: string, include: readonly string[]): ResolvedProject {
  const base = runtimeProject(dir, { include: ['**/*.test.ts'] })
  const coverage: SerializedCoverageConfig = {
    provider: 'istanbul',
    globalRoot: dir,
    projectRoot: dir,
    include,
    includeRoot: true,
    force: [],
    testFiles: ['**/*.test.ts'],
    testRegex: [],
    testIgnorePatterns: [],
    excludePatterns: ['/node_modules/'],
    excludePaths: [],
  }
  return { ...base, config: { ...base.config, coverage } }
}

/** Each file's state and errors, for an assertion that names what went wrong. */
function filesOf(summary: RunSummary): Record<string, string> {
  return Object.fromEntries(
    summary.files.map((file) => [
      file.file.path,
      [file.state, ...file.errors.map((error) => error.message)].join(': '),
    ]),
  )
}

describe('a watch session with Istanbul coverage', () => {
  it('a warm worker covers its files in the second run too: the maps it sent once are kept', async () => {
    const p = await project(FILES)
    const session = await createWatchSession([withCoverage(p.dir, ['src/**/*.ts'])], {
      cache: false,
      pool: { kind: 'inline', maxWorkers: 1 },
      stderr: new Collect(),
      changes: () => ({ close: () => {} }),
    })
    try {
      for (const round of [1, 2]) {
        const summary = await session.run({ bus: createReporterBus([]) })
        assert.deepEqual(filesOf(summary), { 'a.test.ts': 'pass' }, `run ${round}`)
        const pricing = summary.coverage?.map[p.path('src/pricing.ts')]
        assert.deepEqual(Object.values(pricing?.f ?? {}), [1, 0], `run ${round}'s own counts`)
      }
    } finally {
      await session.close()
    }
  })
})
