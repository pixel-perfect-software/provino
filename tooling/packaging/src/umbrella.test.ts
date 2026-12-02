import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'provino'
import { binScript, runCommand } from './exec.ts'
import { ADD_ONS, INTERNAL_ENTRIES } from './internal-entries.ts'
import { readManifest } from './package-json.ts'
import { scratchDir } from './test-support.ts'
import { umbrellaEntries, umbrellaPasses, WORKER_ENTRIES, workerRefs } from './umbrella.ts'
import { ROOT } from './workspace.ts'

describe('the umbrella names every module a worker is given by file (D21)', () => {
  test('each row is an entry file of the build, under worker/, with a source that exists', () => {
    const dir = join(ROOT, 'packages', 'provino')
    const entries = umbrellaEntries(dir)
    for (const [specifier, name] of Object.entries(WORKER_ENTRIES)) {
      assert.match(name, /^worker\/[a-z-]+$/, specifier)
      assert.ok(existsSync(join(dir, entries[name] ?? 'missing')), `${specifier}: ${entries[name]}`)
    }
    const names = Object.values(WORKER_ENTRIES)
    assert.equal(new Set(names).size, names.length)
  })

  test("the umbrella's own entries are its exports and its bin", () => {
    const entries = umbrellaEntries(join(ROOT, 'packages', 'provino'))
    assert.equal(entries.index, 'src/index.ts')
    assert.equal(entries.config, 'src/config.ts')
    // D234: no dialect subpath (`provino/jest`, `provino/vitest`).
    assert.equal(entries.jest, undefined)
    assert.equal(entries.vitest, undefined)
    assert.equal(entries.cli, 'src/cli.ts')
    // The add-ons' engine (D187) is the umbrella's; their own files are not (B27f).
    assert.equal(entries['internal/jest-runtime'], 'src/internal/engine/jest-runtime.ts')
    assert.equal(entries['worker/jest-runtime'], undefined)
    assert.ok(!Object.values(entries).some((source) => /dialect-(?:jest|vitest)/.test(source)))
  })

  test('every provino/internal/* target an add-on is built against is one of its exports, and back', () => {
    const manifest = readManifest(join(ROOT, 'packages', 'provino'))
    const exported = Object.keys(manifest.exports)
      .filter((subpath) => subpath.startsWith('./internal/'))
      .map((subpath) => `provino${subpath.slice(1)}`)
      .sort()
    const targets = [
      ...new Set(Object.values(INTERNAL_ENTRIES).flatMap((table) => Object.values(table))),
    ].sort()
    assert.deepEqual(targets, exported)
  })

  test("the add-ons are provino's own list of them (its DIALECT_ADD_ONS)", async () => {
    // Read by URL: provino's sources are not this package's to import.
    const { DIALECT_ADD_ONS } = (await import(
      new URL('../../../packages/provino/src/internal/add-on.ts', import.meta.url).href
    )) as { readonly DIALECT_ADD_ONS: Readonly<Record<string, string>> }
    assert.deepEqual(Object.values(DIALECT_ADD_ONS).sort(), [...ADD_ONS].sort())
  })
})

describe('the umbrella build (B27i)', () => {
  test('each of its three passes checks that its entries are written where exports name them', () => {
    const passes = umbrellaPasses(join(ROOT, 'packages', 'provino'))
    assert.equal(passes.length, 3)
    for (const [index, pass] of passes.entries()) {
      const names = ([pass.plugins] as unknown[])
        .flat(Number.POSITIVE_INFINITY)
        .map((plugin) => (plugin as { readonly name?: string } | null | undefined)?.name)
      assert.ok(names.includes('provino-entry-files'), `pass ${index}: ${names.join(', ')}`)
    }
  })
})

describe('the worker-ref plugin', () => {
  const hooks = (workerRefs() as readonly unknown[])[0] as {
    transform: { handler: (code: string, id: string) => { code: string } | null }
    renderChunk: (code: string, chunk: { fileName: string }) => { code: string } | null
  }

  test('writes each resolve as a path to that entry, relative to the chunk that holds it', () => {
    const source = [
      "const a = import.meta.resolve('@provino/orchestrator/worker/main')",
      'const b = import.meta.resolve(\n  "@provino/expect/table",\n)',
      "const c = import.meta.resolve('es-module-lexer')",
      '',
    ].join('\n')
    const marked = hooks.transform.handler(source, '/x/a.ts')
    assert.ok(marked !== null)
    assert.match(marked.code, /es-module-lexer/, 'a third-party resolve is left alone')
    const inRoot = hooks.renderChunk(marked.code, { fileName: 'shared.js' })
    assert.match(inRoot?.code ?? '', /new URL\("\.\/worker\/main\.js", import\.meta\.url\)\.href/)
    assert.match(inRoot?.code ?? '', /new URL\("\.\/worker\/expect-table\.js", import\.meta\.url\)/)
    const inWorker = hooks.renderChunk(marked.code, { fileName: 'worker/expect-table.js' })
    assert.match(inWorker?.code ?? '', /new URL\("\.\/main\.js", import\.meta\.url\)\.href/)
    assert.match(inWorker?.code ?? '', /new URL\("\.\/expect-table\.js", import\.meta\.url\)/)
  })

  test("an add-on's file fails the build: its refs are the add-on's own (D187)", () => {
    for (const specifier of ['@provino/dialect-jest/internal/runtime', '@provino/dialect-vitest']) {
      assert.throws(
        () => hooks.transform.handler(`import.meta.resolve('${specifier}')`, '/x/a.ts'),
        /an add-on's file is the add-on's own to name, D187/,
      )
    }
  })

  test('a @provino specifier the table does not know fails the build', () => {
    assert.throws(
      () => hooks.transform.handler("import.meta.resolve('@provino/mock')", '/x/a.ts'),
      /names a package the umbrella doesn't bundle as an entry/,
    )
  })

  test('a resolve whose specifier is not a literal fails the build: it could name any package', () => {
    for (const call of [
      'import.meta.resolve(name)',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the text of a call, not a template
      'import.meta.resolve(`@provino/${name}`)',
      "import.meta.resolve('@provino/' + name)",
      'import.meta.resolve(\n  name,\n)',
    ]) {
      assert.throws(
        () => hooks.transform.handler(`const a = ${call}\n`, '/x/a.ts'),
        /import\.meta\.resolve needs a string literal/,
        call,
      )
    }
  })

  test('a comment that names the call is not a call', () => {
    const source =
      '// the worker is found with import.meta.resolve(name)\n/**\n * import.meta.resolve(x)\n */\nexport const a = 1\n'
    assert.equal(hooks.transform.handler(source, '/x/a.ts'), null)
  })

  test('leaves a module with no resolve call as it is', () => {
    assert.equal(hooks.transform.handler('export const a = 1', '/x/a.ts'), null)
    assert.equal(hooks.renderChunk('export const a = 1', { fileName: 'a.js' }), null)
  })
})

describe('knip gate (T1.6)', () => {
  /** A scratch project with an entry file that uses `used.ts`, and `files` over or beside them. */
  function knip(
    files: Readonly<Record<string, string>>,
    dependencies: Readonly<Record<string, string>> = {},
  ): { status: number | null; output: string } {
    const dir = scratchDir('knip', {
      'package.json': JSON.stringify({
        name: 'planted',
        version: '1.0.0',
        type: 'module',
        main: 'index.ts',
        dependencies,
      }),
      'knip.json': JSON.stringify({ entry: ['index.ts'], project: ['*.ts'] }),
      'index.ts': "import { used } from './used.ts'\nexport const a = used\n",
      'used.ts': 'export const used = 1\n',
      ...files,
    })
    return runCommand(process.execPath, [binScript('knip', 'knip'), '--no-progress'], {
      cwd: dir,
      timeoutMs: 120_000,
    })
  }

  test('a clean project passes', () => {
    const { status, output } = knip({})
    assert.equal(status, 0, output)
  })

  test('an unused file, an import the package.json does not list and a dependency nothing imports each fail, naming it', () => {
    const { status, output } = knip(
      {
        'orphan.ts': 'export const orphan = 1\n',
        'index.ts':
          "import { used } from './used.ts'\nimport 'not-declared'\nexport const a = used\n",
      },
      { 'declared-but-unused': '1.0.0' },
    )
    assert.notEqual(status, 0, output)
    assert.match(output, /Unused files[\s\S]*orphan\.ts/)
    assert.match(output, /Unlisted dependencies[\s\S]*not-declared/)
    assert.match(output, /Unused dependencies[\s\S]*declared-but-unused/)
  })
})
