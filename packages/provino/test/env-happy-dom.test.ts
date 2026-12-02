// A native project (no dialect) with `environment: 'happy-dom'`: DOM APIs work, nothing of one
// file's window reaches the next, a window's timers are cancelled at teardown, and a node is an
// `Object` of the test's realm. Through the source and the built bins on every pool.
import { describe, expect, test } from 'provino'
import { nativeProject, nativeRunArgs, outcomesByFile, POOLS, runBin } from './support.ts'

const A = [
  "import { expect, it } from 'provino'",
  "it('has a window with the default url, and writes to it', () => {",
  '  expect(window).toBe(globalThis)',
  "  expect(location.href).toBe('http://localhost:3000/')",
  '  document.body.innerHTML = \'<p id="mark">a</p>\'',
  '  globalThis.leakedByA = 1',
  "  expect(document.getElementById('mark')?.textContent).toBe('a')",
  "  expect(document.createElement('div') instanceof Object).toBe(true)",
  "  expect(new DOMException('x') instanceof Error).toBe(true)",
  '})',
  "it('has the APIs a component calls', () => {",
  "  const el = document.createElement('div')",
  '  document.body.append(el)',
  "  expect([typeof matchMedia, typeof ResizeObserver, typeof el.scrollIntoView, typeof el.animate]).toEqual(['function', 'function', 'function', 'function'])",
  '})',
  "it('queues a window timer that the next file never sees', () => {",
  '  window.setTimeout(() => { globalThis.firedAfterA = true }, 5)',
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

const CONFIG =
  "export default { include: ['tests/**/*.test.ts'], environment: 'happy-dom', isolation: 'registry' }\n"

describe('a native project on happy-dom', () => {
  for (const bin of ['source', 'built'] as const) {
    for (const pool of POOLS) {
      test(`${bin} bin, --pool ${pool}`, async () => {
        const dir = await nativeProject({ 'tests/a.test.ts': A, 'tests/b.test.ts': B }, CONFIG)
        const ran = await runBin(bin, nativeRunArgs(pool), { cwd: dir })
        const outcomes = await outcomesByFile(dir)
        expect(outcomes.get('a.test.ts'), ran.stderr).toBe('passed,passed,passed')
        expect(outcomes.get('b.test.ts'), ran.stderr).toBe('passed')
        expect(ran.status).toBe(0)
      })
    }
  }

  test('a happy-dom project still gets nothing of jsdom', async () => {
    const dir = await nativeProject({ 'tests/a.test.ts': A, 'tests/b.test.ts': B }, CONFIG)
    const ran = await runBin('source', nativeRunArgs('forks'), { cwd: dir })
    expect(ran.stderr).not.toMatch(/jsdom/)
  })
})
