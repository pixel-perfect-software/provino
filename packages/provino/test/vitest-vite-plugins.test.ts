// B25g (T3.9, T11.15's bridge): a Vitest project whose Vite config has plugins, through `provino
// vitest` and the bin, held to `cli/vitest-vite-plugin` (Vitest 5.0.5): a virtual module a plugin
// resolves and loads, a module a plugin transforms and a `define`, each test's title holding what
// the module saw. The project's own `vitest` (the bridge runs its `resolveConfig`) is linked into
// the copy, as an install would have it.
import assert from 'node:assert/strict'
import { mkdir, readFile, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { it } from 'provino'
import { provinoVitest, withVitestFixture } from './vitest-recorded.ts'

/** The `vitest` package the workspace installs (a devDependency of the Vitest dialect). */
function vitestPackageDir(): string {
  const from = createRequire(join(import.meta.dirname, '../../dialect-vitest/package.json'))
  return dirname(from.resolve('vitest/package.json'))
}

it('cli/vitest-vite-plugin', () =>
  withVitestFixture('cli/vitest-vite-plugin', async (fixture, root) => {
    await mkdir(join(root, 'node_modules'), { recursive: true })
    await symlink(vitestPackageDir(), join(root, 'node_modules', 'vitest'), 'dir')
    const ended = await provinoVitest(fixture, root, ['--reporter=json', '--outputFile=out.json'])
    assert.equal(ended.code, fixture.golden.observed?.exitCode, ended.stderr)
    const json = JSON.parse(await readFile(join(root, 'out.json'), 'utf8')) as {
      readonly testResults: readonly {
        readonly assertionResults: readonly { readonly title: string; readonly status: string }[]
      }[]
    }
    // By title: the files run in parallel, so the document's order is the order they finished.
    const byTitle = (a: { readonly title: string }, b: { readonly title: string }): number =>
      a.title.localeCompare(b.title)
    const seen = json.testResults
      .flatMap((file) => file.assertionResults.map(({ title, status }) => ({ title, status })))
      .sort(byTitle)
    const expected = (fixture.golden.files ?? [])
      .flatMap((file) =>
        (file.tests ?? []).map((test) => ({
          title: test.id.path.join(' > '),
          status: test.status,
        })),
      )
      .sort(byTitle)
    assert.deepEqual(seen, expected, ended.stderr)
    // What the bridge applies is no longer "read and not applied".
    assert.doesNotMatch(
      ended.stderr,
      /plugins are read by the Vite bridge|define is read and not applied/,
    )
  }))
