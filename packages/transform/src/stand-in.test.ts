// A ts-jest rule Provino runs itself: the project's TypeScript goes through the Oxc pipeline, the
// real ts-jest and TypeScript are never loaded, and only a file a guard rejects, or a rule that
// needs ts-jest, reaches it. The host here is the real one over the real ts-jest 29.4.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CoverageInstrumenter, JsonValue, TransformRecord } from '@provino/types'
import { afterAll, describe, expect, it } from 'provino'
import ts from 'typescript'
import { blockPolicy } from './hoist/test-policies.ts'
import { createJestHost, type HostStats, type JestHost, type StandIn } from './jest-host/index.ts'
import { standInEmitsStrict } from './jest-host/stand-in/index.ts'
import { createPipeline } from './pipeline.ts'

const TS_JEST = fileURLToPath(import.meta.resolve('ts-jest'))

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const BASE = { module: 'commonjs', target: 'es2022', esModuleInterop: true, strict: true }

interface Setup {
  readonly tsconfig?: object
  readonly files?: Readonly<Record<string, string>>
  readonly options?: JsonValue
  readonly cacheDir?: string
  readonly instrumenter?: CoverageInstrumenter
}

interface Project {
  readonly root: string
  readonly stats: HostStats
  readonly host: JestHost
  transform(file: string, source: string, extra?: { instrument?: boolean }): TransformRecord
}

function tree(setup: Setup): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-stand-in-')))
  roots.push(root)
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: setup.tsconfig ?? BASE }),
  )
  for (const [path, text] of Object.entries(setup.files ?? {})) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

async function project(
  setup: Setup,
  root: string = tree(setup),
  wrap: (host: JestHost) => JestHost = (host) => host,
): Promise<Project> {
  const stats: HostStats = { loads: 0 }
  const host = wrap(
    await createJestHost(
      {
        rules: [
          {
            pattern: '\\.[jt]sx?$',
            transformer: { module: TS_JEST, export: 'default' },
            options: setup.options ?? { tsconfig: '<rootDir>/tsconfig.json', diagnostics: false },
          },
        ],
        ignorePatterns: ['/node_modules/'],
        config: { rootDir: root, cwd: root, id: 'stand-in' },
        hoistedMarkers: [],
      },
      { stats, cacheDir: setup.cacheDir ?? false },
    ),
  )
  const pipeline = createPipeline({
    root,
    typescript: 'oxc',
    tsconfig: false,
    hoist: blockPolicy,
    cache: setup.cacheDir === undefined ? false : { dir: setup.cacheDir },
    transformers: host,
    ...(setup.instrumenter === undefined ? {} : { instrumenter: setup.instrumenter }),
  })
  return {
    root,
    stats,
    host,
    transform: (file, source, extra) => {
      // ts-jest's program reads the file itself.
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), source)
      return pipeline.transform({
        filename: join(root, file),
        source,
        role: 'source',
        consumer: 'import',
        instrument: extra?.instrument ?? false,
      })
    },
  }
}

describe('a ts-jest rule Provino runs itself', () => {
  it('compiles TypeScript with Oxc and never loads ts-jest', async () => {
    const p = await project({})
    const record = p.transform(
      'a.ts',
      'enum Color { Red, Blue }\nexport const c: Color = Color.Blue\nexport const n: number = 1\n',
    )
    expect(record.diagnostics).toEqual([])
    expect(record.code).not.toContain(': number')
    expect(record.code).toContain('Color')
    expect(record.format).toBe('esm')
    expect(p.stats.loads).toBe(0)
  })

  it('sends only the file a guard rejects to ts-jest, which loads once', async () => {
    const p = await project({})
    p.transform('plain.ts', 'export const x: number = 1\n')
    expect(p.stats.loads).toBe(0)
    const standard = 'function d(...a: unknown[]) {}\n@d class A {}\nexport { A }\n'
    const hosted = p.transform('standard.ts', standard)
    expect(p.stats.loads).toBe(1)
    // ts-jest's output is CommonJS.
    expect(hosted.code).toContain('exports')
    p.transform('standard2.ts', standard)
    p.transform('plain2.ts', 'export const y = 2\n')
    expect(p.stats.loads).toBe(1)
  })

  it('keeps ts-jest for the whole rule when it does something Oxc cannot', async () => {
    const off = await project({ tsconfig: { ...BASE, esModuleInterop: false } })
    expect(off.transform('a.ts', 'export const x: number = 1\n').code).toContain('exports')
    expect(off.stats.loads).toBe(1)
    const babel = await project({
      options: { tsconfig: '<rootDir>/tsconfig.json', astTransformers: { before: ['x'] } },
    })
    expect(babel.host.standInFor?.(join(babel.root, 'a.ts'))).toBeNull()
  })

  it('follows the opt-out key in the nearest package.json', async () => {
    const run = await project({ files: { 'package.json': '{"provino":{"tsJest":"run"}}' } })
    run.transform('a.ts', 'export const x: number = 1\n')
    expect(run.stats.loads).toBe(1)
    const native = await project({ files: { 'package.json': '{"provino":{"tsJest":"native"}}' } })
    native.transform('a.ts', 'export const x: number = 1\n')
    expect(native.stats.loads).toBe(0)
  })

  it('assigns class fields by default, as ts-jest does for an unset target', async () => {
    const p = await project({ tsconfig: { module: 'commonjs', esModuleInterop: true } })
    const record = p.transform('a.ts', 'export class A { x: number = 1; y?: string }\n')
    expect(record.code).toContain('this.x = 1')
    expect(record.code).not.toContain('y;')
  })

  it('writes the strict directive into a script file and not a module', async () => {
    const p = await project({ tsconfig: { ...BASE, alwaysStrict: true } })
    expect(p.transform('script.ts', 'const a: number = 1\n').code.startsWith('"use strict";')).toBe(
      true,
    )
    expect(p.transform('mod.ts', 'export const a: number = 1\n').code).not.toContain('use strict')
  })

  it('runs JavaScript as written unless allowJs is on', async () => {
    const source = 'const a = 1\nmodule.exports = { a }\n'
    const off = await project({})
    const record = off.transform('a.js', source)
    expect(record.code).toBe(source)
    expect(record.staticMocks).toEqual([])
    expect(off.stats.loads).toBe(0)
    const on = await project({ tsconfig: { ...BASE, allowJs: true } })
    expect(on.transform('a.js', "jest.mock('./x')\nmodule.exports = 1\n").staticMocks).toHaveLength(
      1,
    )
  })

  it('hoists a mock whose factory reads any name, as ts-jest checks no factory', async () => {
    const p = await project({})
    const record = p.transform(
      'a.ts',
      "import { x } from './x'\nconst outer = 1\njest.mock('./x', () => ({ x: outer }))\nexport { x }\n",
    )
    expect(record.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(record.staticMocks).toHaveLength(1)
  })

  it('applies the rule to legacy decorators with the helpers in the file', async () => {
    const p = await project({ tsconfig: { ...BASE, experimentalDecorators: true } })
    const record = p.transform('a.ts', 'function d(t: Function) {}\n@d export class A {}\n')
    expect(record.code).not.toContain('@oxc-project/runtime')
    expect(p.stats.loads).toBe(0)
  })

  it('sends a file whose decorator metadata reads an imported enum to ts-jest', async () => {
    const files = {
      'e.ts': 'export enum Kind { A }\nexport class C {}\n',
    }
    const tsconfig = { ...BASE, experimentalDecorators: true, emitDecoratorMetadata: true }
    const p = await project({ tsconfig, files })
    const withEnum =
      "import { Kind } from './e'\nfunction d(...a: unknown[]) {}\nexport class S { @d k!: Kind }\n"
    p.transform('uses-enum.ts', withEnum)
    expect(p.stats.loads).toBe(1)
    const fine = await project({ tsconfig, files })
    fine.transform(
      'uses-class.ts',
      "import { C } from './e'\nfunction d(...a: unknown[]) {}\nexport class S { @d k!: C }\n",
    )
    expect(fine.stats.loads).toBe(0)
  })

  it('leaves a file ts-jest returns as text to ts-jest', async () => {
    const p = await project({
      options: {
        tsconfig: '<rootDir>/tsconfig.json',
        diagnostics: false,
        stringifyContentPathRegex: '\\.content\\.ts$',
      },
    })
    p.transform('x.content.ts', 'export const a = 1\n')
    expect(p.stats.loads).toBe(1)
  })

  it('strips in place for the coverage pass, then instruments', async () => {
    const seen: string[] = []
    const instrumenter: CoverageInstrumenter = {
      name: 'test',
      instrument(code, _filename, _map) {
        seen.push(code)
        return { code: `/*cov*/${code}`, map: null }
      },
    }
    const p = await project({ instrumenter })
    const source = 'export const a: number = 1\n'
    const record = p.transform('a.ts', source, { instrument: true })
    // The strip keeps every offset: the instrumenter reads the source's own positions.
    expect(seen).toEqual(['export const a         = 1\n'])
    expect(record.code.startsWith('/*cov*/')).toBe(true)
    expect(p.stats.loads).toBe(0)
  })

  it('refuses a coverage request with no instrumenter, as the Oxc path does', async () => {
    const p = await project({})
    expect(() => p.transform('a.ts', 'export const a: number = 1\n', { instrument: true })).toThrow(
      /instrumenter/,
    )
  })
})

describe('the cache around a stand-in file', () => {
  it('serves a native file from the cache, and a guard-rejected file without trying Oxc again', async () => {
    const cacheDir = join(tree({}), '.cache')
    const standard = 'function d(...a: unknown[]) {}\n@d class A {}\nexport { A }\n'
    const cold = await project({ cacheDir })
    const nativeCold = cold.transform('plain.ts', 'export const x: number = 1\n')
    cold.transform('standard.ts', standard)
    expect(nativeCold.fromCache).toBe(false)
    expect(cold.stats.loads).toBe(1)

    const warm = await project({ cacheDir }, cold.root)
    const nativeWarm = warm.transform('plain.ts', 'export const x: number = 1\n')
    const hostedWarm = warm.transform('standard.ts', standard)
    expect(nativeWarm.fromCache).toBe(true)
    expect(nativeWarm.code).toBe(nativeCold.code)
    expect(hostedWarm.fromCache).toBe(true)
    expect(hostedWarm.code).toContain('exports')
    expect(warm.stats.loads).toBe(0)
  })

  it('does not read an imported declaration again on a hit, and reads it again when it changes', async () => {
    const tsconfig = { ...BASE, experimentalDecorators: true, emitDecoratorMetadata: true }
    const files = { 'c.ts': 'export class C {}\n' }
    const cacheDir = join(tree({}), '.cache')
    const source =
      "import { C } from './c'\nfunction d(...a: unknown[]) {}\nexport class S { @d k!: C }\n"
    let classified = 0
    const counting = (host: JestHost): JestHost => ({
      ...host,
      standInFor(filename) {
        const standIn = host.standInFor?.(filename) ?? null
        if (standIn === null) return null
        const wrapped: StandIn = {
          ...standIn,
          probe(from) {
            const probe = standIn.probe(from)
            return {
              ...probe,
              classify(specifier, name) {
                classified++
                return probe.classify(specifier, name)
              },
            }
          },
        }
        return wrapped
      },
    })
    const root = tree({ tsconfig, files })
    const cold = await project({ tsconfig, cacheDir }, root, counting)
    cold.transform('s.ts', source)
    expect(classified).toBe(1)
    const warm = await project({ tsconfig, cacheDir }, root, counting)
    expect(warm.transform('s.ts', source).fromCache).toBe(true)
    expect(classified).toBe(1)
    writeFileSync(join(root, 'c.ts'), 'export enum C { A }\n')
    const changed = await project({ tsconfig, cacheDir }, root, counting)
    changed.transform('s.ts', source)
    expect(classified).toBe(2)
    expect(changed.stats.loads).toBe(1)
  })
})

describe('the strict directive follows how TypeScript reads the file', () => {
  const script = 'const a: number = 1\n'
  /** What TypeScript's own program emits for one file of a project with these options. */
  const tsc = (fileName: string, compilerOptions: ts.CompilerOptions): string => {
    const root = tree({ files: { [fileName]: script } })
    const program = ts.createProgram([join(root, fileName)], {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      ...compilerOptions,
    })
    let text = ''
    program.emit(undefined, (_name, output) => {
      text = output
    })
    return text
  }
  const LOOSE = { module: 'commonjs', target: 'es2022', esModuleInterop: true }

  it('adds it to every file under moduleDetection force, as tsc does', async () => {
    expect(tsc('script.ts', { moduleDetection: ts.ModuleDetectionKind.Force })).toMatch(
      /^"use strict"/,
    )
    expect(tsc('script.ts', {})).not.toMatch(/^"use strict"/)
    const forced = await project({ tsconfig: { ...LOOSE, moduleDetection: 'force' } })
    expect(forced.transform('script.ts', script).code.startsWith('"use strict";')).toBe(true)
    const auto = await project({ tsconfig: LOOSE })
    expect(auto.transform('script.ts', script).code).not.toContain('use strict')
  })

  it('adds it to a .cts file whatever it holds, as tsc does', () => {
    expect(tsc('script.cts', {})).toMatch(/^"use strict"/)
    expect(
      standInEmitsStrict({ alwaysStrict: false, moduleDetectionForce: false }, 'x/script.cts'),
    ).toBe(true)
    expect(
      standInEmitsStrict({ alwaysStrict: false, moduleDetectionForce: false }, 'x/script.ts'),
    ).toBe(false)
  })
})

describe('the key covers what the guards read in other files', () => {
  const importer = "import { v } from './consts'\nexport const x = v\n"

  it('misses when a source file appears beside the declaration file it was kept for', async () => {
    const cacheDir = join(tree({}), '.cache')
    const root = tree({ files: { 'consts.d.ts': 'export declare const v: number\n' } })
    const before = await project({ cacheDir }, root)
    before.transform('a.ts', importer)
    // Nothing to run: ts-jest takes it.
    expect(before.stats.loads).toBe(1)

    writeFileSync(join(root, 'consts.ts'), 'export const v = 1\n')
    const after = await project({ cacheDir }, root)
    const record = after.transform('a.ts', importer)
    expect(record.fromCache).toBe(false)
    expect(after.stats.loads).toBe(0)
    expect(record.format).toBe('esm')
  })

  it('misses when the source file goes, leaving only the declaration file', async () => {
    const cacheDir = join(tree({}), '.cache')
    const root = tree({
      files: {
        'consts.ts': 'export const v = 1\n',
        'consts.d.ts': 'export declare const v: number\n',
      },
    })
    const before = await project({ cacheDir }, root)
    before.transform('a.ts', importer)
    expect(before.stats.loads).toBe(0)

    rmSync(join(root, 'consts.ts'))
    const after = await project({ cacheDir }, root)
    const record = after.transform('a.ts', importer)
    expect(record.fromCache).toBe(false)
    expect(after.stats.loads).toBe(1)
  })

  it('misses when an imported const enum stops being one, for a file with no decorators', async () => {
    const cacheDir = join(tree({}), '.cache')
    const root = tree({ files: { 'consts.ts': 'export const enum E { A = 1 }\n' } })
    const use = "import { E } from './consts'\nexport const x = E.A\n"
    const before = await project({ cacheDir }, root)
    before.transform('a.ts', use)
    expect(before.stats.loads).toBe(1)

    writeFileSync(join(root, 'consts.ts'), 'export enum E { A = 1 }\n')
    const after = await project({ cacheDir }, root)
    expect(after.transform('a.ts', use).fromCache).toBe(false)
    expect(after.stats.loads).toBe(0)
  })
})
