// A native project (no dialect) with `environment: 'happy-dom'`: the window is the global, nothing of
// one file's window reaches the next, and a frame queued on the window is cancelled at teardown.
// Through the source bin on every pool and the built bin on forks; the environment's own cases
// (defaults, options, `instanceof`, the browser APIs) are in `packages/env-happy-dom`.
import { describe, expect, test } from 'provino'
import {
  NATIVE_HAPPY_DOM_CONFIG,
  nativeProject,
  nativeRunArgs,
  outcomesByFile,
  POOLS,
  runBin,
} from './support.ts'

const A = [
  "import { expect, it } from 'provino'",
  "it('has a window as the global, and writes to it', () => {",
  '  expect(window).toBe(globalThis)',
  '  document.body.innerHTML = \'<p id="mark"></p>\'',
  '  globalThis.leakedByA = 1',
  "  expect(document.getElementById('mark')).not.toBeNull()",
  '})',
  "it('queues a frame on the happy-dom window that the next file never sees', () => {",
  '  requestAnimationFrame(() => { globalThis.firedAfterA = true })',
  '})',
  '',
].join('\n')

const B = [
  "import { expect, it } from 'provino'",
  "it('starts from a new document and global', async () => {",
  "  expect(document.getElementById('mark')).toBeNull()",
  "  expect(document.body.innerHTML).toBe('')",
  "  expect('leakedByA' in globalThis).toBe(false)",
  '  await new Promise((resolve) => setTimeout(resolve, 30))',
  "  expect('firedAfterA' in globalThis).toBe(false)",
  '})',
  '',
].join('\n')

describe('a native project on happy-dom', () => {
  const cases = [...POOLS.map((pool) => ['source', pool] as const), ['built', 'forks'] as const]
  for (const [bin, pool] of cases) {
    test(`${bin} bin, --pool ${pool}`, async () => {
      const dir = await nativeProject(
        { 'tests/a.test.ts': A, 'tests/b.test.ts': B },
        NATIVE_HAPPY_DOM_CONFIG,
      )
      const ran = await runBin(bin, nativeRunArgs(pool), { cwd: dir })
      const outcomes = await outcomesByFile(dir)
      expect(outcomes.get('a.test.ts'), ran.stderr).toBe('passed,passed')
      expect(outcomes.get('b.test.ts'), ran.stderr).toBe('passed')
      expect(ran.status).toBe(0)
    })
  }
})
