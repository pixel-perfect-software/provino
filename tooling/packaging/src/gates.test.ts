// The planted cases of the two gates that run real tools (T1.6): API Extractor refuses an export
// with no release tag, and publint and attw refuse a pack whose entry points don't resolve.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, expect, test } from 'provino'
import { type ApiEntry, extract, publicApiChanged, reportBlocks } from './api-reports.ts'
import { attwTarball, lintPackAsync, publintTarball } from './lint-pack.ts'
import { packPackage, packPackageAsync } from './pack.ts'
import { readManifest } from './package-json.ts'
import { scratchDir } from './test-support.ts'
import type { WorkspacePackage } from './workspace.ts'

/** A package in a temp directory: its package.json, and `files` (relative path → text). */
function plantedPackage(
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, string>>,
): WorkspacePackage {
  const dir = scratchDir('planted', { 'package.json': JSON.stringify(manifest), ...files })
  return { dir, rel: 'planted', manifest: readManifest(dir) }
}

function entryOf(pkg: WorkspacePackage): ApiEntry {
  return {
    pkg,
    name: 'index',
    dts: join(pkg.dir, 'dist', 'index.d.ts'),
    report: 'etc/planted.api.md',
  }
}

describe('API Extractor gate (T1.6)', () => {
  test('an export with no release tag fails, naming it', () => {
    const pkg = plantedPackage(
      { name: '@provino/planted', version: '1.0.0', type: 'module' },
      {
        'dist/index.d.ts': [
          '/** Tagged. @public */',
          'export declare function tagged(): void;',
          '/** Forgot the tag. */',
          'export declare function untagged(): void;',
          '',
        ].join('\n'),
      },
    )
    const result = extract(entryOf(pkg), scratchDir('api-work'))
    assert.equal(result.errors.length, 1, result.errors.join('\n'))
    assert.match(result.errors[0] ?? '', /ae-missing-release-tag: "untagged"/)
  })

  test('tagged exports pass and the report shows each declaration with its tier', () => {
    const pkg = plantedPackage(
      { name: '@provino/planted', version: '1.0.0', type: 'module' },
      {
        'dist/index.d.ts': [
          '/** @public */',
          'export declare function stable(a: number): string;',
          '/** @beta */',
          'export declare function evolving(): void;',
          '',
        ].join('\n'),
      },
    )
    const result = extract(entryOf(pkg), scratchDir('api-work'))
    assert.deepEqual(result.errors, [])
    assert.deepEqual(
      reportBlocks(result.report ?? '').flatMap((block) =>
        block.tag === 'none' ? [] : [block.tag],
      ),
      // API Extractor orders declarations by name: `evolving` before `stable`.
      ['beta', 'public'],
    )
    // LF, so a report written on one system is the report on every other.
    assert.ok(!(result.report ?? '').includes('\r'))
  })

  test('an untagged forgotten type needs no tag, and the report shows it as @public', () => {
    const pkg = plantedPackage(
      { name: '@provino/planted', version: '1.0.0', type: 'module' },
      {
        'dist/index.d.ts': [
          'interface Opts {',
          '    a: number;',
          '}',
          '/** @public */',
          'declare function f(o: Opts): void;',
          'export { f };',
          '',
        ].join('\n'),
      },
    )
    const result = extract(entryOf(pkg), scratchDir('api-work'))
    expect(result.errors).toEqual([])
    expect(result.forgotten).toEqual(['Opts'])
    expect(result.report).toContain('// @public (undocumented)\ninterface Opts {')
  })

  test('an untagged export still fails beside a forgotten type', () => {
    const pkg = plantedPackage(
      { name: '@provino/planted', version: '1.0.0', type: 'module' },
      {
        'dist/index.d.ts': [
          'interface Opts {',
          '    a: number;',
          '}',
          '/** @public */',
          'declare function f(o: Opts): void;',
          'declare function g(): void;',
          'export { f, g };',
          '',
        ].join('\n'),
      },
    )
    const result = extract(entryOf(pkg), scratchDir('api-work'))
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatch(/ae-missing-release-tag: "g"/)
  })

  test('an untagged export whose local name a forgotten type shares still fails', () => {
    const pkg = plantedPackage(
      { name: '@provino/planted', version: '1.0.0', type: 'module' },
      {
        // The export's local name is `Opts`, as is the forgotten type's in `b.d.ts`.
        'dist/index.d.ts':
          "export { Opts as Public } from './a.js';\nexport { f } from './b.js';\n",
        'dist/a.d.ts': 'export interface Opts {\n    x: 1;\n}\n',
        'dist/b.d.ts': [
          '/** @internal */',
          'interface Opts {',
          '    y: 2;',
          '}',
          '/** @public */',
          'export declare function f(o: Opts): void;',
          '',
        ].join('\n'),
      },
    )
    const result = extract(entryOf(pkg), scratchDir('api-work'))
    expect(result.forgotten).toEqual(['Opts'])
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatch(/ae-missing-release-tag: "Opts"/)
  })

  const report = (body: string): string => `## API Report File\n\n\`\`\`ts\n\n${body}\n\n\`\`\`\n`

  test('a changed @public signature counts as a public change; a @beta one does not', () => {
    const before = report(
      '// @public\nexport function a(x: number): void;\n\n// @beta\nexport function b(): void;',
    )
    const publicChanged = report(
      '// @public\nexport function a(x: string): void;\n\n// @beta\nexport function b(): void;',
    )
    const betaChanged = report(
      '// @public\nexport function a(x: number): void;\n\n// @beta\nexport function b(y: number): void;',
    )
    assert.equal(publicApiChanged(before, publicChanged), true)
    assert.equal(publicApiChanged(before, betaChanged), false)
    assert.equal(publicApiChanged(before, before), false)
  })

  test('adding, removing or demoting a @public declaration is a public change', () => {
    const one = report('// @public\nexport function a(): void;')
    const two = report(
      '// @public\nexport function a(): void;\n\n// @public\nexport function c(): void;',
    )
    const demoted = report('// @beta\nexport function a(): void;')
    assert.equal(publicApiChanged(one, two), true)
    assert.equal(publicApiChanged(two, one), true)
    assert.equal(publicApiChanged(one, demoted), true)
    // A package whose first report is committed has a new public API.
    assert.equal(publicApiChanged(undefined, one), true)
    assert.equal(publicApiChanged(undefined, report('// @beta\nexport function a(): void;')), false)
  })

  const exportedRow = '// @public\nexport function f(): Row;'

  test('a forgotten type that first appears is no change; one whose shape changed is', () => {
    const row = (shape: string): string => `// @public\ninterface Row {\n    a: ${shape};\n}`
    expect(
      publicApiChanged(report(exportedRow), report(`${exportedRow}\n\n${row('number')}`)),
    ).toBe(false)
    expect(
      publicApiChanged(
        report(`${exportedRow}\n\n${row('number')}`),
        report(`${exportedRow}\n\n${row('string')}`),
      ),
    ).toBe(true)
    const same = report(`${exportedRow}\n\n${row('number')}`)
    expect(publicApiChanged(same, same)).toBe(false)
  })

  test('a forgotten type moving off @public, or onto it with a new shape, is a change', () => {
    const public_ = report(`${exportedRow}\n\n// @public\ninterface Row {\n    a: number;\n}`)
    const beta = report(`${exportedRow}\n\n// @beta\ninterface Row {\n    a: number;\n}`)
    const betaOld = report(`${exportedRow}\n\n// @beta\ninterface Row {\n    a: string;\n}`)
    expect(publicApiChanged(public_, beta)).toBe(true)
    expect(publicApiChanged(betaOld, public_)).toBe(true)
  })

  test('a changed const enum is a change', () => {
    const enums = (a: string): string =>
      report(
        `${exportedRow}\n\n// @public\nconst enum A {\n    ${a}\n}\n\n// @public\nconst enum B {\n    Y = 0\n}`,
      )
    expect(publicApiChanged(enums('X = 0'), enums('X = 1'))).toBe(true)
  })

  test('a change to either half of a merged forgotten declaration is a change', () => {
    const merged = (shape: string): string =>
      report(
        `${exportedRow}\n\n// @public\ninterface Row {\n    a: ${shape};\n}\n\n// @public\nconst Row: unique symbol;`,
      )
    expect(publicApiChanged(merged('number'), merged('string'))).toBe(true)
  })

  test('a changed block whose name cannot be read is a change', () => {
    const global = (type: string): string =>
      report(`${exportedRow}\n\n// @public\ndeclare global {\n    var x: ${type};\n}`)
    expect(publicApiChanged(global('number'), global('string'))).toBe(true)
  })
})

describe('publint and attw gate (T1.6)', () => {
  const good = {
    name: '@provino/planted-good',
    version: '1.0.0',
    type: 'module',
    files: ['dist'],
    exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
  }

  test('a package whose entry points resolve passes both', () => {
    const out = scratchDir('packs')
    const pkg = plantedPackage(good, {
      'dist/index.js': 'export const a = 1\n',
      'dist/index.d.ts': 'export declare const a: 1\n',
    })
    const packed = packPackage(pkg, out)
    assert.equal(publintTarball(packed, pkg.dir), undefined)
    assert.equal(attwTarball(packed, pkg.dir), undefined)
  })

  test('a types condition that names a file the pack lacks fails publint', () => {
    const out = scratchDir('packs')
    const pkg = plantedPackage(
      { ...good, name: '@provino/planted-no-types' },
      { 'dist/index.js': 'export const a = 1\n' },
    )
    assert.equal(publintTarball(packPackage(pkg, out), pkg.dir)?.tool, 'publint')
  })

  test('an entry point an ES module cannot import fails attw', () => {
    const out = scratchDir('packs')
    // Only `require` and `types`: no condition an `import` matches, so ESM resolution finds nothing.
    const pkg = plantedPackage(
      {
        ...good,
        name: '@provino/planted-require-only',
        exports: { '.': { types: './dist/index.d.ts', require: './dist/index.cjs' } },
      },
      { 'dist/index.cjs': 'exports.a = 1\n', 'dist/index.d.ts': 'export declare const a: 1\n' },
    )
    assert.equal(attwTarball(packPackage(pkg, out), pkg.dir)?.tool, 'attw')
  })

  test('an entry point written in CommonJS under "type": "module" fails publint', () => {
    const out = scratchDir('packs')
    const pkg = plantedPackage(
      { ...good, name: '@provino/planted-cjs' },
      {
        'dist/index.js': 'module.exports = { a: 1 }\n',
        'dist/index.d.ts': 'export declare const a: 1\n',
      },
    )
    const packed = packPackage(pkg, out)
    assert.equal(publintTarball(packed, pkg.dir)?.tool, 'publint')
  })

  test('the async path hygiene takes finds what the sync one does', async () => {
    const out = scratchDir('packs')
    const clean = plantedPackage(
      { ...good, name: '@provino/planted-async-good' },
      {
        'dist/index.js': 'export const a = 1\n',
        'dist/index.d.ts': 'export declare const a: 1\n',
      },
    )
    assert.deepEqual(await lintPackAsync(await packPackageAsync(clean, out), clean.dir), [])
    const broken = plantedPackage(
      {
        ...good,
        name: '@provino/planted-async-require-only',
        exports: { '.': { types: './dist/index.d.ts', require: './dist/index.cjs' } },
      },
      { 'dist/index.cjs': 'exports.a = 1\n', 'dist/index.d.ts': 'export declare const a: 1\n' },
    )
    const packed = packPackage(broken, out)
    const sync = [publintTarball(packed, broken.dir), attwTarball(packed, broken.dir)].filter(
      (problem) => problem !== undefined,
    )
    assert.ok(sync.length > 0)
    assert.deepEqual(await lintPackAsync(await packPackageAsync(broken, out), broken.dir), sync)
  })
})
