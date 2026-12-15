// The plan for a ts-jest rule, one test per row of the rule-level table, over fake installs whose
// packages hold only a manifest (nothing is loaded).
import type { JsonValue } from '@provino/types'
import { afterAll, describe, expect, test } from 'provino'
import { createKeyContext } from '../key/context.ts'
import { createTrees, fakePackages, type Tree } from '../key/test-support.ts'
import type { TsJestMode } from './opt-out.ts'
import { planTsJestStandIn, type StandInPlan } from './plan.ts'

const trees = createTrees()
afterAll(trees.cleanup)

interface Setup {
  readonly files?: Record<string, string>
  readonly options?: JsonValue
  readonly config?: Record<string, JsonValue>
  readonly mode?: TsJestMode
  readonly tsVersion?: string
  readonly tsJestVersion?: string
  readonly env?: Record<string, string | undefined>
  /** An existing tree to plan over, so two plans differ only by what changed. */
  readonly tree?: Tree
}

function planFor(setup: Setup = {}): { plan: StandInPlan; tree: Tree } {
  const files = {
    ...fakePackages({
      'ts-jest': setup.tsJestVersion ?? '29.4.15',
      typescript: setup.tsVersion ?? '5.9.3',
    }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { esModuleInterop: true } }),
    ...setup.files,
  }
  const tree = setup.tree ?? trees.make()
  for (const [path, text] of Object.entries(files)) tree.put(path, text)
  const ctx = createKeyContext({ cwd: tree.root, env: setup.env ?? {}, nodeVersion: 'v26.0.0' })
  const modulePath = tree.path('node_modules/ts-jest/dist/index.js')
  const plan = planTsJestStandIn(
    {
      rule: {
        pattern: '.',
        transformer: { module: modulePath, export: 'default' },
        options: setup.options ?? {},
      },
      config: { rootDir: tree.root, cwd: tree.root, ...setup.config },
      pkg: {
        name: 'ts-jest',
        version: setup.tsJestVersion ?? '29.4.15',
        dir: tree.path('node_modules/ts-jest'),
      },
      mode: setup.mode ?? 'native',
    },
    ctx,
  )
  return { plan, tree }
}

function keeps(setup: Setup, reason: RegExp): void {
  const { plan } = planFor(setup)
  expect(plan.kind).toBe('keep')
  if (plan.kind === 'keep') expect(plan.reason).toMatch(reason)
}

function standIn(setup: Setup = {}): Extract<StandInPlan, { kind: 'stand-in' }> {
  const { plan } = planFor(setup)
  if (plan.kind !== 'stand-in') throw new Error(`kept: ${plan.reason}`)
  return plan
}

describe('rule-level triggers keep ts-jest', () => {
  test('the opt-out key', () => keeps({ mode: 'run' }, /provino.*tsJest/))

  test('a version outside the recognised range', () => {
    keeps({ tsJestVersion: '29.4.16' }, /version/)
    keeps({ tsJestVersion: '29.3.4' }, /version/)
    expect(standIn({ tsJestVersion: '29.4.0' }).kind).toBe('stand-in')
  })

  test('babelConfig, including true and a path', () => {
    keeps({ options: { babelConfig: true } }, /babelConfig/)
    keeps({ options: { babelConfig: '<rootDir>/.babelrc' } }, /babelConfig/)
    expect(standIn({ options: { babelConfig: false } }).kind).toBe('stand-in')
  })

  test('babelConfig set under globals is merged under the rule options', () => {
    keeps({ config: { globals: { 'ts-jest': { babelConfig: true } } } }, /babelConfig/)
    expect(
      standIn({
        config: { globals: { 'ts-jest': { babelConfig: true } } },
        options: { babelConfig: false },
      }).kind,
    ).toBe('stand-in')
  })

  test('astTransformers with an entry, and not an empty one', () => {
    keeps({ options: { astTransformers: { before: ['x/y'] } } }, /astTransformers/)
    keeps({ options: { astTransformers: { after: [{ path: './t.js' }] } } }, /astTransformers/)
    expect(standIn({ options: { astTransformers: {} } }).kind).toBe('stand-in')
  })

  test('a compiler other than typescript', () => {
    keeps({ options: { compiler: 'ttypescript' } }, /compiler/)
    expect(standIn({ options: { compiler: 'typescript' } }).kind).toBe('stand-in')
  })

  test('TS_JEST_HOOKS in the environment', () => {
    keeps({ env: { TS_JEST_HOOKS: './hooks.js' } }, /TS_JEST_HOOKS/)
    expect(standIn({ env: { TS_JEST_HOOKS: '' } }).kind).toBe('stand-in')
  })

  test('an unreadable tsconfig, and one whose extends is missing', () => {
    keeps({ options: { tsconfig: '<rootDir>/nope.json' } }, /cannot read/)
    keeps(
      { files: { 'tsconfig.json': JSON.stringify({ extends: './base.json' }) } },
      /cannot be found/,
    )
  })

  test('an inline tsconfig with extends', () => {
    keeps({ options: { tsconfig: { extends: './x.json' } } }, /extends/)
  })

  test('a missing typescript package', () => {
    const tree = trees.make({ ...fakePackages({ 'ts-jest': '29.4.15' }) })
    const ctx = createKeyContext({ cwd: tree.root, env: {}, nodeVersion: 'v26.0.0' })
    const result = planTsJestStandIn(
      {
        rule: {
          pattern: '.',
          transformer: { module: tree.path('x'), export: 'default' },
          options: {},
        },
        config: { rootDir: tree.root, cwd: tree.root },
        pkg: { name: 'ts-jest', version: '29.4.15', dir: tree.path('node_modules/ts-jest') },
        mode: 'native',
      },
      ctx,
    )
    expect(result.kind).toBe('keep')
  })

  test('esModuleInterop off keeps ts-jest, and so does unset on TypeScript 5', () => {
    const off = JSON.stringify({ compilerOptions: { esModuleInterop: false } })
    keeps({ files: { 'tsconfig.json': off } }, /esModuleInterop/)
    const unset = JSON.stringify({ compilerOptions: {} })
    keeps({ files: { 'tsconfig.json': unset } }, /esModuleInterop/)
    keeps({ files: { 'tsconfig.json': unset }, tsVersion: '5.9.3' }, /esModuleInterop/)
  })

  test('esModuleInterop unset is on from TypeScript 6 (its default)', () => {
    const unset = JSON.stringify({ compilerOptions: {} })
    expect(standIn({ files: { 'tsconfig.json': unset }, tsVersion: '6.0.3' }).kind).toBe('stand-in')
  })

  test('esModuleInterop set in a tsconfig the first extends, and inline, counts', () => {
    const plan = standIn({
      files: {
        'tsconfig.json': JSON.stringify({ extends: './base.json' }),
        'base.json': JSON.stringify({ compilerOptions: { esModuleInterop: true } }),
      },
    })
    expect(plan.emit.esModuleInterop).toBe(true)
    const none = JSON.stringify({ compilerOptions: {} })
    expect(
      standIn({
        files: { 'tsconfig.json': none },
        options: { tsconfig: { esModuleInterop: true } },
      }).kind,
    ).toBe('stand-in')
  })

  test('jsx preserve and react-native', () => {
    for (const jsx of ['preserve', 'react-native', 'Preserve']) {
      keeps(
        {
          files: {
            'tsconfig.json': JSON.stringify({ compilerOptions: { esModuleInterop: true, jsx } }),
          },
        },
        /jsx/,
      )
    }
  })

  test('importsNotUsedAsValues preserve and error, not remove', () => {
    for (const value of ['preserve', 'error']) {
      keeps(
        {
          files: {
            'tsconfig.json': JSON.stringify({
              compilerOptions: { esModuleInterop: true, importsNotUsedAsValues: value },
            }),
          },
        },
        /importsNotUsedAsValues/,
      )
    }
    const remove = JSON.stringify({
      compilerOptions: { esModuleInterop: true, importsNotUsedAsValues: 'remove' },
    })
    expect(standIn({ files: { 'tsconfig.json': remove } }).kind).toBe('stand-in')
  })
})

describe('what a stand-in plan holds', () => {
  test('stringifyContentPathRegex becomes the files kept for ts-jest', () => {
    expect(standIn({ options: { stringifyContentPathRegex: '\\.html$' } }).keep).toEqual([
      '\\.html$',
    ])
    expect(standIn().keep).toEqual([])
  })

  test('a stringifyContentPathRegex that is not a string cannot be decided', () => {
    keeps({ options: { stringifyContentPathRegex: { source: 'x' } } }, /stringifyContentPathRegex/)
  })

  test('useESM, diagnostics and tsconfig include and types change nothing, and isolatedModules is read for const enums only', () => {
    const plain = standIn()
    const tsconfig = JSON.stringify({
      compilerOptions: { esModuleInterop: true, isolatedModules: true, types: ['node'] },
      include: ['src'],
    })
    const noisy = standIn({
      files: { 'tsconfig.json': tsconfig },
      options: { useESM: true, isolatedModules: true, diagnostics: { ignoreCodes: [1] } },
    })
    expect(noisy.emit).toEqual({ ...plain.emit, isolatedModules: true })
    expect(noisy.allowJs).toBe(plain.allowJs)
    expect(noisy.alwaysStrict).toBe(plain.alwaysStrict)
  })

  test("the emit options are the config's with extends applied, and the inline object over them", () => {
    const plan = standIn({
      files: {
        'tsconfig.json': JSON.stringify({
          extends: './base.json',
          compilerOptions: { jsx: 'react', jsxFactory: 'h' },
        }),
        'base.json': JSON.stringify({
          compilerOptions: {
            target: 'es2022',
            esModuleInterop: true,
            experimentalDecorators: true,
          },
        }),
      },
      options: { tsconfig: '<rootDir>/tsconfig.json' },
    })
    expect(plan.emit).toMatchObject({
      jsx: 'react',
      jsxFactory: 'h',
      target: 'es2022',
      experimentalDecorators: true,
    })
    const inline = standIn({ options: { tsconfig: { target: 'es2017', jsx: 'react-jsx' } } })
    expect(inline.emit).toMatchObject({ target: 'es2017', jsx: 'react-jsx', esModuleInterop: true })
  })

  test('a project with no tsconfig and an inline esModuleInterop is planned from the inline options', () => {
    const tree = trees.make({ ...fakePackages({ 'ts-jest': '29.4.15', typescript: '5.9.3' }) })
    const ctx = createKeyContext({ cwd: tree.root, env: {}, nodeVersion: 'v26.0.0' })
    const plan = planTsJestStandIn(
      {
        rule: {
          pattern: '.',
          transformer: { module: tree.path('x'), export: 'default' },
          options: { tsconfig: { esModuleInterop: true } },
        },
        config: { rootDir: tree.root, cwd: tree.root },
        pkg: { name: 'ts-jest', version: '29.4.15', dir: tree.path('node_modules/ts-jest') },
        mode: 'native',
      },
      ctx,
    )
    expect(plan.kind).toBe('stand-in')
  })

  test('allowJs follows the config', () => {
    expect(standIn().allowJs).toBe(false)
    const on = JSON.stringify({ compilerOptions: { esModuleInterop: true, allowJs: true } })
    expect(standIn({ files: { 'tsconfig.json': on } }).allowJs).toBe(true)
  })

  test('alwaysStrict: set, implied by strict on TypeScript 5, always on from 6 unless false', () => {
    const config = (compilerOptions: Record<string, JsonValue>): Record<string, string> => ({
      'tsconfig.json': JSON.stringify({
        compilerOptions: { esModuleInterop: true, ...compilerOptions },
      }),
    })
    expect(standIn({ files: config({}) }).alwaysStrict).toBe(false)
    expect(standIn({ files: config({ strict: true }) }).alwaysStrict).toBe(true)
    expect(standIn({ files: config({ alwaysStrict: true }) }).alwaysStrict).toBe(true)
    expect(standIn({ files: config({ strict: true, alwaysStrict: false }) }).alwaysStrict).toBe(
      false,
    )
    expect(standIn({ files: config({}), tsVersion: '6.0.3' }).alwaysStrict).toBe(true)
    expect(
      standIn({ files: config({ alwaysStrict: false }), tsVersion: '6.0.3' }).alwaysStrict,
    ).toBe(false)
  })

  test('strictNullChecks: the option, else strict on TypeScript 5, else on from 6 unless strict is false', () => {
    const config = (compilerOptions: Record<string, JsonValue>): Record<string, string> => ({
      'tsconfig.json': JSON.stringify({
        compilerOptions: { esModuleInterop: true, ...compilerOptions },
      }),
    })
    expect(standIn({ files: config({}) }).emit.strictNullChecks).toBe(false)
    expect(standIn({ files: config({ strict: true }) }).emit.strictNullChecks).toBe(true)
    expect(
      standIn({ files: config({ strict: true, strictNullChecks: false }) }).emit.strictNullChecks,
    ).toBe(false)
    expect(standIn({ files: config({}), tsVersion: '6.0.3' }).emit.strictNullChecks).toBe(true)
    expect(
      standIn({ files: config({ strict: false }), tsVersion: '6.0.3' }).emit.strictNullChecks,
    ).toBe(false)
  })

  test('the digest moves with a tsconfig in the chain, an option, and the TypeScript version', () => {
    const tree = trees.make()
    const digest = (setup: Setup = {}): string => standIn({ ...setup, tree }).digest
    const base = digest()
    expect(digest()).toBe(base)
    const strict = JSON.stringify({ compilerOptions: { esModuleInterop: true, strict: true } })
    expect(digest({ files: { 'tsconfig.json': strict } })).not.toBe(base)
    expect(digest({ options: { tsconfig: { jsx: 'react' } } })).not.toBe(base)
    expect(digest({ tsVersion: '6.0.3' })).not.toBe(digest({ tsVersion: '5.9.3' }))
  })
})

describe('deprecated option names', () => {
  const names: [string, JsonValue][] = [
    ['tsConfig', '<rootDir>/tsconfig.json'],
    ['tsConfigFile', '<rootDir>/tsconfig.json'],
    ['useBabelrc', false],
    ['skipBabel', true],
    ['typeCheck', true],
    ['enableTsDiagnostics', false],
  ]
  for (const [name, value] of names) {
    test(`globals['ts-jest'].${name} keeps ts-jest, which rewrites it before it reads the options`, () => {
      keeps(
        { config: { globals: { 'ts-jest': { [name]: value } } } },
        /globals\.ts-jest\..*deprecated/,
      )
    })
  }

  test('globals.__TS_CONFIG__ and globals.__TRANSFORM_HTML__ keep ts-jest', () => {
    keeps({ config: { globals: { __TS_CONFIG__: { target: 'es5' } } } }, /__TS_CONFIG__/)
    keeps({ config: { globals: { __TRANSFORM_HTML__: true } } }, /__TRANSFORM_HTML__/)
  })

  test('the same names among the rule options are ignored by ts-jest, so they change nothing', () => {
    expect(standIn({ options: { tsConfig: 'nope.json', useBabelrc: true } }).kind).toBe('stand-in')
  })
})

describe('compiler options read from the compiler version', () => {
  const tsconfig = (compilerOptions: object): Record<string, string> => ({
    'tsconfig.json': JSON.stringify({
      compilerOptions: { esModuleInterop: true, ...compilerOptions },
    }),
  })

  test('preserveValueImports counts below TypeScript 5.5 only (TS5102 removed it)', () => {
    const files = tsconfig({ preserveValueImports: true, isolatedModules: true })
    expect(standIn({ files, tsVersion: '5.4.5' }).emit.preserveValueImports).toBe(true)
    for (const tsVersion of ['5.5.0', '5.9.3', '6.0.3']) {
      expect(standIn({ files, tsVersion }).emit.preserveValueImports).toBeUndefined()
    }
  })

  test('moduleDetection force is read, in any case', () => {
    expect(standIn().moduleDetectionForce).toBe(false)
    expect(standIn({ files: tsconfig({ moduleDetection: 'force' }) }).moduleDetectionForce).toBe(
      true,
    )
    expect(standIn({ files: tsconfig({ moduleDetection: 'auto' }) }).moduleDetectionForce).toBe(
      false,
    )
  })

  test('reactNamespace and the const enum options reach the emit options', () => {
    const { emit } = standIn({
      files: tsconfig({ jsx: 'react', reactNamespace: 'Preact', preserveConstEnums: true }),
    })
    expect(emit).toMatchObject({ reactNamespace: 'Preact', preserveConstEnums: true })
  })
})
