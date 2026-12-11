// Isolation `none` keeps one environment for a worker, and a docblock that names another kind
// switches it for that file: the files below run in one worker, in path order, and each sees the
// environment its docblock (or the project's default) names, with the previous one gone from the
// global. A Vitest project (`isolate: false`) whose docblock environments are Provino's own jsdom
// and node, never a Jest environment class, which runs at the `realm` tier only.
import { mkdir, realpath, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'provino'
import { spawnCli, trackedProjects } from './support.ts'

const makeProject = trackedProjects()

const DIALECT_MODULES = fileURLToPath(
  new URL('../../dialect-vitest/node_modules/', import.meta.url),
)

const isDom = (expected: boolean, docblock = ''): string =>
  `${docblock}test('document is ${expected ? 'defined' : 'undefined'}', () => {\n  expect(typeof document).toBe('${expected ? 'object' : 'undefined'}')\n})\n`

const JSDOM = '/**\n * @vitest-environment jsdom\n */\n'

describe('a docblock under isolation none', () => {
  it('switches the worker environment for the file that names it, and back', async () => {
    const project = await makeProject({
      'tests/a.test.js': isDom(false),
      'tests/b.test.js': isDom(true, JSDOM),
      'tests/c.test.js': isDom(false),
      'tests/d.test.js': isDom(true, JSDOM),
      'tests/e.test.js': isDom(true, JSDOM),
      'vitest.config.mjs':
        "export default { test: { globals: true, isolate: false, environment: 'node', include: ['tests/**/*.test.js'] } }\n",
    })
    const target = join(project.dir, 'node_modules', 'jsdom')
    await mkdir(join(target, '..'), { recursive: true })
    await symlink(await realpath(join(DIALECT_MODULES, 'jsdom')), target, 'dir')
    const ended = await spawnCli(['vitest', 'run', '--maxWorkers=1'], { cwd: project.dir })
    const output = `${ended.stdout}\n${ended.stderr}`
    expect(ended.code, output).toBe(0)
    expect(output).toMatch(/5 passed/)
  })
})
