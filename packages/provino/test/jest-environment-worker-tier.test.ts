// A Jest environment class runs only in a vm context of its own, the `realm` tier. A Jest-dialect
// `provino.config` at `none` or `registry` that a docblock points at one (`@jest-environment
// jsdom`, which the dialect resolves to the project's jest-environment-jsdom, and so does
// `@jest-environment node`, to jest-environment-node's class through the adapter) fails that file
// with `ORCH_BAD_ENVIRONMENT`, naming the tier it needs, while the files on the project's own
// environment pass.
import { resolveNeutralProject } from '@provino/config'
import {
  createJestConfigReader,
  JEST_ENVIRONMENT_ADAPTER,
  jestCli,
  jestNodeDialect,
} from '@provino/dialect-jest/internal/node'
import { describe, expect, it } from 'provino'
import { linkEnvironments } from './recorded-run.ts'
import { spawnCli, trackedProjects } from './support.ts'

const makeProject = trackedProjects()

const NODE_FILE =
  "test('runs on the node environment', () => {\n  expect(typeof document).toBe('undefined')\n})\n"
const docblocked = (name: string, environment: string): string =>
  `/**\n * @jest-environment ${environment}\n */\n${NODE_FILE.replace('runs on the node environment', name)}`

describe('a Jest environment class at a tier other than realm', () => {
  for (const isolation of ['none', 'registry'] as const) {
    for (const environment of ['jsdom', 'node'] as const) {
      it(`fails the file whose docblock names ${environment} under isolation '${isolation}'`, async () => {
        const project = await makeProject(
          {
            'tests/a.test.js': NODE_FILE,
            'tests/b.test.js': docblocked(`asks for ${environment}`, environment),
          },
          `export default { dialect: 'jest', include: ['tests/**/*.test.js'], isolation: '${isolation}', environment: 'node' }\n`,
        )
        await linkEnvironments(project.dir)
        const ended = await spawnCli(['run', '--config', project.config, '--maxWorkers', '1'], {
          cwd: project.dir,
        })
        const output = `${ended.stdout}${ended.stderr}`
        expect(ended.code, output).toBe(1)
        expect(output).toMatch(/PASS .*a\.test\.js/)
        expect(output).toMatch(/FAIL .*b\.test\.js/)
        expect(output).toMatch(
          new RegExp(
            `b\\.test\\.js asks for the environment "${environment}" in its docblock, which can't run at the isolation tier '${isolation}'`,
          ),
        )
        expect(output).toMatch(
          /supports the realms \["context"\], not 'worker'.*isolation tier 'realm'/,
        )
      })
    }
  }
})

describe('the Jest environment adapter', () => {
  it('lists the realm context only, and config refuses it at the other tiers', async () => {
    expect(JEST_ENVIRONMENT_ADAPTER.realms).toEqual(['context'])
    const project = await makeProject({}, '{}\n')
    await linkEnvironments(project.dir)
    const reader = createJestConfigReader({ argv: jestCli.parse([]).argv, cwd: project.dir })
    const source = {
      kind: 'inline',
      path: project.dir,
      text: JSON.stringify({ testEnvironment: 'jest-environment-jsdom' }),
    } as const
    const resolved = await reader.resolve(await reader.load(source), source)
    const { globalConfig, configs } = resolved.value
    const [neutral] = reader.toNeutral({ globalConfig, configs }).value
    expect(neutral).toBeDefined()
    if (neutral === undefined) return
    const environments = { [neutral.environment.name]: JEST_ENVIRONMENT_ADAPTER }
    // The reader sets no tier of its own; the dialect's policy default is what a tier comes from.
    const resolve = (isolation: 'realm' | 'registry' | 'none' | 'process') =>
      resolveNeutralProject(
        {
          ...neutral,
          policy: {
            ...neutral.policy,
            orchestrator: {
              ...neutral.policy?.orchestrator,
              isolationDefault: { default: isolation },
            },
          },
        },
        { dialect: jestNodeDialect, environments, ci: false },
      )
    expect((await resolve('realm')).isolation).toBe('realm')
    for (const isolation of ['registry', 'none', 'process'] as const) {
      await expect(resolve(isolation)).rejects.toMatchObject({ code: 'CONFIG_UNSUPPORTED' })
    }
  })
})
