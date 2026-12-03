import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'provino'
import { NOTICES_FILE } from './pack-contents.ts'
import { type PackageManifest, readManifest } from './package-json.ts'
import {
  chunkFileName,
  type EntryOutputs,
  entriesOf,
  entryFiles,
  PRESET,
  packageConfig,
  packageConfigs,
} from './preset.ts'
import { scratchDir } from './test-support.ts'
import { publicPackages, ROOT } from './workspace.ts'

function manifest(exports: PackageManifest['exports']): PackageManifest {
  return { ...readManifest(join(ROOT, 'packages/core')), name: 'planted', exports }
}

describe('the shared tsdown preset (T1.6)', () => {
  test('is ESM for Node 22.15 with Oxc declarations', () => {
    assert.equal(PRESET.format, 'esm')
    assert.equal(PRESET.platform, 'node')
    assert.equal(PRESET.target, 'node22.15')
    assert.deepEqual(PRESET.dts, { generator: 'oxc', sourcemap: false })
  })

  test('builds one entry per exports subpath that has a source file, named by its import target', () => {
    const entries = entriesOf(
      manifest({
        '.': {
          'provino-source': './src/index.ts',
          types: './dist/index.d.ts',
          import: './dist/index.js',
        },
        './node': {
          'provino-source': './src/node/index.ts',
          types: './dist/node/index.d.ts',
          import: './dist/node/index.js',
        },
        './package.json': { 'provino-source': './package.json', default: './package.json' },
      }),
    )
    assert.deepEqual(
      entries.map(({ subpath, name, source }) => [subpath, name, source]),
      [
        ['.', 'index', 'src/index.ts'],
        ['./node', 'node/index', 'src/node/index.ts'],
      ],
    )
  })

  test('a subpath with no import condition is declarations only, and a package is one or the other', () => {
    const typesOnly = entriesOf(
      manifest({ '.': { 'provino-source': './src/index.ts', types: './dist/index.d.ts' } }),
    )
    assert.deepEqual(
      typesOnly.map(({ name, typesOnly }) => [name, typesOnly]),
      [['index', true]],
    )
    assert.throws(
      () =>
        entriesOf(
          manifest({
            '.': { 'provino-source': './src/index.ts', types: './dist/index.d.ts' },
            './x': {
              'provino-source': './src/x.ts',
              types: './dist/x.d.ts',
              import: './dist/x.js',
            },
          }),
        ),
      /some exports have an "import" condition and some have none/,
    )
  })

  test("a subpath whose types name a file that isn't its entry, or whose import is not a dist file, fails the build", () => {
    assert.throws(
      () =>
        entriesOf(
          manifest({
            '.': {
              'provino-source': './src/index.ts',
              types: './dist/index.d.ts',
              import: './index.js',
            },
          }),
        ),
      /needs an "import" condition/,
    )
    assert.throws(
      () =>
        entriesOf(
          manifest({
            '.': {
              'provino-source': './src/index.ts',
              types: './dist/other.d.ts',
              import: './dist/index.js',
            },
          }),
        ),
      /types must be \.\/dist\/index\.d\.ts/,
    )
  })

  test('an add-on is held to its own worker subpath, not to any of them (D234)', () => {
    const addOn = (name: string, subpath: string): string =>
      scratchDir('addon', {
        'package.json': JSON.stringify({
          name,
          type: 'module',
          peerDependencies: { provino: 'workspace:*' },
          exports: {
            '.': {
              'provino-source': './src/index.ts',
              types: './dist/index.d.ts',
              import: './dist/index.js',
            },
            [subpath]: {
              'provino-source': './src/worker.ts',
              types: `./dist/${subpath.slice(2)}.d.ts`,
              import: `./dist/${subpath.slice(2)}.js`,
            },
          },
        }),
        'src/index.ts': 'export {}\n',
        'src/worker.ts': 'export {}\n',
      })
    assert.equal(packageConfigs(addOn('@provino/dialect-jest', './internal/runtime')).length, 2)
    assert.equal(packageConfigs(addOn('@provino/dialect-vitest', './runtime')).length, 2)
    assert.throws(
      () => packageConfigs(addOn('@provino/dialect-jest', './runtime')),
      /dialect-jest: an add-on needs a "\.\/internal\/runtime" export/,
    )
    assert.throws(
      () => packageConfigs(addOn('@provino/dialect-vitest', './internal/runtime')),
      /dialect-vitest: an add-on needs a "\.\/runtime" export/,
    )
  })

  test("the build fails when an entry isn't written to the file its exports name (B27i)", () => {
    const generate = (names: readonly string[], outputs: EntryOutputs, bundle: object): void => {
      const [plugin] = entryFiles(names, outputs)
      const hooks = plugin as unknown as {
        generateBundle: (options: unknown, bundle: object) => void
      }
      hooks.generateBundle({}, bundle)
    }
    const chunk = (name: string, fileName: string, isEntry = true) => ({
      type: 'chunk',
      name,
      fileName,
      isEntry,
    })
    const both: EntryOutputs = { js: true, declarations: true }
    const declarations: EntryOutputs = { js: false, declarations: true }
    // `provino`'s root before B27i: a shared declaration chunk took `index.d.ts`.
    const taken = {
      'index.d.ts': chunk('index.d', 'index.d.ts', false),
      'index5.d.ts': chunk('index.d', 'index5.d.ts'),
    }
    assert.throws(
      () => generate(['index'], declarations, taken),
      /entry index\.d: written to index5\.d\.ts, not index\.d\.ts/,
    )
    assert.throws(
      () =>
        generate(
          ['index'],
          { js: true, declarations: false },
          { 'index2.js': chunk('index', 'index2.js') },
        ),
      /entry index: written to index2\.js, not index\.js/,
    )
    // Two subpaths with one source: two JavaScript entries, one declaration file.
    const oneSource = {
      'index.js': chunk('index', 'index.js'),
      'other.js': chunk('other', 'other.js'),
      'index.d.ts': chunk('index.d', 'index.d.ts'),
    }
    assert.throws(
      () => generate(['index', 'other'], both, oneSource),
      /entries not written: other\.d\.ts/,
    )
    generate(['index', 'node/index'], both, {
      'index.js': chunk('index', 'index.js'),
      'node/index.js': chunk('node/index', 'node/index.js'),
      'index.d.ts': chunk('index.d', 'index.d.ts'),
      'node/index.d.ts': chunk('node/index.d', 'node/index.d.ts'),
      'chunks/index.d.ts': chunk('index.d', 'chunks/index.d.ts', false),
    })
    generate(['index'], declarations, { 'index.d.ts': chunk('index.d', 'index.d.ts') })
    // Shared declaration chunks go to `chunks/`; JavaScript chunks keep tsdown's own name.
    assert.equal(chunkFileName({ name: 'index.d' }), 'chunks/[name].d.ts')
    assert.equal(chunkFileName({ name: 'failure-message' }), '[name].js')
    assert.equal(
      (PRESET.outputOptions as { readonly chunkFileNames?: unknown }).chunkFileNames,
      chunkFileName,
    )
    // Every package's build carries it.
    const plugins = packageConfig(join(ROOT, 'packages', 'env-node')).plugins
    const names = (Array.isArray(plugins) ? plugins : []).map(
      (item) => (item as { name?: string }).name,
    )
    assert.ok(names.includes('provino-entry-files'), String(names))
  })

  test("a package's config keeps its declared dependencies external and allows no other import", () => {
    const dir = scratchDir('preset', {
      'package.json': JSON.stringify({
        name: '@provino/planted',
        type: 'module',
        exports: {
          '.': {
            'provino-source': './src/index.ts',
            types: './dist/index.d.ts',
            import: './dist/index.js',
          },
        },
        dependencies: { zod: '1.0.0' },
        peerDependencies: { jsdom: '*' },
        devDependencies: { 'only-dev': '1.0.0' },
      }),
    })
    const config = packageConfig(dir)
    assert.equal(config.cwd, dir)
    assert.deepEqual(config.entry, { index: 'src/index.ts' })
    assert.deepEqual(config.deps, {
      onlyBundle: [],
      onlyImport: ['@provino/planted', 'jsdom', 'zod'],
    })
  })
})

describe('every published package is built by the preset', () => {
  const packages = publicPackages().filter((pkg) => pkg.manifest.name !== 'provino')

  test('has a build script that points at the shared config', () => {
    assert.ok(packages.length >= 19, `${packages.length} packages`)
    for (const pkg of packages) {
      assert.equal(
        pkg.manifest.scripts.build,
        'tsdown --config ../../tooling/packaging/tsdown.config.ts',
        pkg.manifest.name,
      )
    }
  })

  test('lists provino-source, then types, then import for every subpath, and ships only dist', () => {
    for (const pkg of packages) {
      // `dist`, and the notices file where the build holds copied code (`pnpm hygiene` `packs`
      // fails a package that needs it and doesn't list it).
      const files = JSON.stringify(pkg.manifest.files)
      assert.ok(
        [['dist'], ['dist', NOTICES_FILE]].some((allowed) => JSON.stringify(allowed) === files),
        `${pkg.manifest.name}: files is ${files}`,
      )
      for (const [subpath, conditions] of Object.entries(pkg.manifest.exports)) {
        assert.deepEqual(
          Object.keys(conditions),
          // `@provino/types` is types only (T1.2): no `import`, and no JavaScript in the pack.
          pkg.manifest.name === '@provino/types'
            ? ['provino-source', 'types']
            : ['provino-source', 'types', 'import'],
          `${pkg.manifest.name} ${subpath}`,
        )
      }
      assert.ok(entriesOf(pkg.manifest).length > 0, pkg.manifest.name)
    }
  })
})

describe('the umbrella build script', () => {
  test('points at the umbrella config', () => {
    const umbrella = publicPackages().find((pkg) => pkg.manifest.name === 'provino')
    assert.equal(
      umbrella?.manifest.scripts.build,
      'tsdown --config ../../tooling/packaging/tsdown.umbrella.config.ts',
    )
  })
})
