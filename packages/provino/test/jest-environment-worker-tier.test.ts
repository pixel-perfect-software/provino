// A Jest environment class runs only in a vm context of its own, the `realm` tier. A Jest-dialect
// `provino.config` at `none` or `registry` that a docblock points at one (`@jest-environment
// jsdom`, which the dialect resolves to the project's jest-environment-jsdom) fails that file
// with `ORCH_BAD_ENVIRONMENT`, naming the tier it needs, while the files on the project's own
// environment pass.
import { mkdir, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'provino'
import { spawnCli, trackedProjects } from './support.ts'

const makeProject = trackedProjects()

const require = createRequire(fileURLToPath(new URL('../../harness/package.json', import.meta.url)))

const NODE_FILE =
  "test('runs on the node environment', () => {\n  expect(typeof document).toBe('undefined')\n})\n"
const JSDOM_FILE = `/**\n * @jest-environment jsdom\n */\n${NODE_FILE.replace('runs on the node environment', 'asks for jsdom')}`

describe('a Jest environment class at a tier other than realm', () => {
  for (const isolation of ['none', 'registry'] as const) {
    it(`fails the file whose docblock names one under isolation '${isolation}'`, async () => {
      const project = await makeProject(
        { 'tests/a.test.js': NODE_FILE, 'tests/b.test.js': JSDOM_FILE },
        `export default { dialect: 'jest', include: ['tests/**/*.test.js'], isolation: '${isolation}', environment: 'node' }\n`,
      )
      await mkdir(join(project.dir, 'node_modules'), { recursive: true })
      await symlink(
        dirname(require.resolve('jest-environment-jsdom/package.json')),
        join(project.dir, 'node_modules', 'jest-environment-jsdom'),
      )
      const ended = await spawnCli(['run', '--config', project.config, '--maxWorkers', '1'], {
        cwd: project.dir,
      })
      const output = `${ended.stdout}${ended.stderr}`
      expect(ended.code, output).toBe(1)
      expect(output).toMatch(/PASS .*a\.test\.js/)
      expect(output).toMatch(/FAIL .*b\.test\.js/)
      expect(output).toMatch(
        new RegExp(
          `b\\.test\\.js asks for the environment "jsdom" in its docblock, which can't run at the isolation tier '${isolation}'`,
        ),
      )
      expect(output).toMatch(
        /supports the realms \["context"\], not 'worker'.*isolation tier 'realm'/,
      )
    })
  }
})
