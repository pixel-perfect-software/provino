// Module mocks under isolation `none` (D223): every file of a worker shares one module graph there,
// so a test file's own `mock` would miss a module an earlier file loaded, and modules loaded against
// it would stay for later files. A file whose `mock` the coordinator can see runs at `registry` on
// its own; one it can't see is refused when the call runs. One worker (`--maxWorkers 1`), and the
// files run largest first (no history yet), so each project below fixes which file goes first.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, test } from 'provino'
import { NATIVE_CONFIG, nativeProject, nativeRunArgs, outcomesByFile, spawnCli } from './support.ts'

const NONE_CONFIG = NATIVE_CONFIG.replace('] }', "], isolation: 'none' }")

/** A comment of `size` characters, so a file sorts before a smaller one. */
const padding = (size: number): string => `// ${'.'.repeat(size)}\n`

const SOURCES: Readonly<Record<string, string>> = {
  'src/dep.ts': "export const value = (): string => 'real'\n",
  'src/uses-dep.ts':
    "import { value } from './dep.ts'\n\nexport const viaHelper = (): string => value()\n",
  // How many times this module was evaluated in the worker's process.
  'src/once.ts': `const host = process as typeof process & { __provinoOnce?: number }
host.__provinoOnce = (host.__provinoOnce ?? 0) + 1
export const evaluations: number = host.__provinoOnce
`,
}

/** A test file with no module mocks: it notes its name on `process` and reads the real module. */
const plain = (
  name: string,
  size: number,
  check = '',
): string => `${padding(size)}import { expect, it } from 'provino'
import { evaluations } from '../src/once.ts'
import { viaHelper } from '../src/uses-dep.ts'

const host = process as typeof process & { __provinoPlain?: string }

it('${name} reads the real module', () => {
  expect(viaHelper()).toBe('real')
${check}  host.__provinoPlain = '${name}'
})
`

/** A test file that replaces `src/dep.ts` and reads it through `src/uses-dep.ts`. */
const mocking = (
  size: number,
): string => `${padding(size)}import { expect, it, mock } from 'provino'
import { viaHelper } from '../src/uses-dep.ts'

mock('../src/dep.ts', () => ({ value: () => 'mocked' }))

it('the helper sees the replacement', () => {
  expect(viaHelper()).toBe('mocked')
})
`

async function runNone(files: Readonly<Record<string, string>>): Promise<{
  code: number | null
  output: string
  found: ReadonlyMap<string, string>
}> {
  const dir = await nativeProject({ ...SOURCES, ...files }, NONE_CONFIG)
  const run = await spawnCli(nativeRunArgs('forks'), { cwd: dir })
  return {
    code: run.code,
    output: `${run.stdout}\n${run.stderr}`,
    found: await outcomesByFile(dir),
  }
}

describe("module mocks under isolation 'none'", () => {
  test('a file that mocks a module an earlier file loaded runs at registry, and the files without mocks still share one graph', async () => {
    const { code, output, found } = await runNone({
      'tests/first.test.ts': plain('first', 600),
      // Ran in the same process as \`first\`, and \`once.ts\` was evaluated once for both: one
      // shared module graph, so this file ran under \`none\`.
      'tests/second.test.ts': plain(
        'second',
        300,
        "  expect(host.__provinoPlain).toBe('first')\n  expect(evaluations).toBe(1)\n",
      ),
      'tests/third.test.ts': mocking(0),
    })
    assert.deepEqual(
      [found.get('first.test.ts'), found.get('second.test.ts'), found.get('third.test.ts')],
      ['passed', 'passed', 'passed'],
      output,
    )
    assert.equal(code, 0, output)
    // One line for the run, not one per file.
    assert.equal(output.match(/ran at isolation 'registry'/g)?.length, 1, output)
    assert.match(output, /1 test file declares module mocks/, output)
  })

  test('a file after one that mocked the module gets the real one', async () => {
    const { code, output, found } = await runNone({
      'tests/first.test.ts': mocking(600),
      'tests/second.test.ts': plain('second', 0),
    })
    assert.deepEqual(
      [found.get('first.test.ts'), found.get('second.test.ts')],
      ['passed', 'passed'],
      output,
    )
    assert.equal(code, 0, output)
  })

  test('a call the coordinator could not see fails the file, naming it and the tier', async () => {
    const { code, output, found } = await runNone({
      // The member's name is computed, so no scan of the text finds the call.
      'tests/hidden.test.ts': `import * as api from 'provino'
import { viaHelper } from '../src/uses-dep.ts'

const name = ['mo', 'ck'].join('') as keyof typeof api
;(api[name] as (specifier: string, factory: () => object) => void)('../src/dep.ts', () => ({
  value: () => 'replaced',
}))

api.it('reads the helper', () => {
  api.expect(viaHelper()).toBe('replaced')
})
`,
    })
    assert.equal(code, 1, output)
    const text = found.get('hidden.test.ts') ?? ''
    assert.match(text, /hidden\.test\.ts/, output)
    assert.match(text, /isolation 'none'/, output)
    assert.match(text, /isolation: 'registry'/, output)
    assert.match(text, /@provino-isolate registry/, output)
  })

  test('a setup file that mocks a module runs every file of the project at registry', async () => {
    const dir = await nativeProject(
      {
        ...SOURCES,
        'tests/setup.ts': `import { mock } from 'provino'

mock('../src/dep.ts', () => ({ value: () => 'from setup' }))
`,
        'tests/first.test.ts': `${padding(300)}import { expect, it } from 'provino'
import { viaHelper } from '../src/uses-dep.ts'

it('first sees the replacement', () => {
  expect(viaHelper()).toBe('from setup')
})
`,
        'tests/second.test.ts': `import { expect, it } from 'provino'
import { viaHelper } from '../src/uses-dep.ts'

it('second sees the replacement', () => {
  expect(viaHelper()).toBe('from setup')
})
`,
      },
      NATIVE_CONFIG.replace('] }', "], isolation: 'none', setupFiles: ['./tests/setup.ts'] }"),
    )
    const run = await spawnCli(nativeRunArgs('forks'), { cwd: dir })
    const output = `${run.stdout}\n${run.stderr}`
    const found = await outcomesByFile(dir)
    assert.deepEqual(
      [found.get('first.test.ts'), found.get('second.test.ts')],
      ['passed', 'passed'],
      output,
    )
    assert.equal(run.code, 0, output)
    assert.equal(output.match(/ran at isolation 'registry'/g)?.length, 1, output)
    assert.match(output, /setup files declare module mocks/, output)
  })
})

describe("a dialect's module mocks under isolation 'none'", () => {
  test("a mock call no scan finds (Jest's doMock in a test body) is refused, never shared with the next file", async () => {
    const dir = await nativeProject(
      {
        ...SOURCES,
        'tests/first.test.ts': `${padding(600)}test('mocks the module in the test body', () => {
  jest.doMock('../src/dep.ts', () => ({ value: () => 'mocked' }))
  const { viaHelper } = require('../src/uses-dep.ts')
  expect(viaHelper()).toBe('mocked')
})
`,
        'tests/second.test.ts': `test('reads the real module', () => {
  const { viaHelper } = require('../src/uses-dep.ts')
  expect(viaHelper()).toBe('real')
})
`,
      },
      "export default { dialect: 'jest', include: ['tests/**/*.test.ts'], isolation: 'none' }\n",
    )
    const run = await spawnCli(nativeRunArgs('forks'), { cwd: dir })
    const output = `${run.stdout}\n${run.stderr}`
    const found = await outcomesByFile(dir)
    assert.equal(found.get('second.test.ts'), 'passed', output)
    const first = found.get('first.test.ts') ?? ''
    assert.notEqual(first, 'passed', output)
    const results = await readFile(join(dir, 'results.json'), 'utf8')
    assert.match(results, /registered from [^"]*first\.test\.ts[^"]*isolation 'none'/, output)
    assert.match(results, /@provino-isolate registry/, output)
    assert.equal(run.code, 1, output)
  })
})
