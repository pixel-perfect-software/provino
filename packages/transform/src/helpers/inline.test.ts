// `inlineHelpers`: Oxc's default is to import its runtime helpers from a package no install holds;
// the ones for legacy decorators are replaced with in-house functions, a line for a line.
import { createRequire } from 'node:module'
import { transformSync } from 'oxc-transform'
import { describe, expect, test } from 'provino'
import { inlineHelpers } from './inline.ts'

const SOURCE = [
  'declare const d: (...a: unknown[]) => void',
  'class A { @d x!: string; @d m(@d p: number): void {} }',
  'export {}',
].join('\n')

function oxc(sourceType: 'module' | 'commonjs'): string {
  return transformSync('a.ts', SOURCE, {
    lang: 'ts',
    sourceType,
    target: 'esnext',
    decorator: { legacy: true, emitDecoratorMetadata: true },
  }).code
}

describe('premise: Oxc imports its decorator helpers from a runtime package', () => {
  test('the default output imports them, as an import and as a require', () => {
    expect(oxc('module')).toMatch(
      /import _decorate from "@oxc-project\/runtime\/helpers\/decorate";/,
    )
    expect(oxc('commonjs')).toMatch(
      /var _decorate = require\("@oxc-project\/runtime\/helpers\/decorate"\);/,
    )
  })

  test('no install of this workspace holds that package, so the output cannot run as it is', () => {
    const require = createRequire(import.meta.url)
    // Built from parts: written whole it reads as an import of a package nothing installs.
    const helper = ['@oxc-project', 'runtime', 'helpers', 'decorate'].join('/')
    expect(() => require.resolve(helper)).toThrow(/Cannot find module/)
  })
})

describe('inlineHelpers', () => {
  test('imports and requires of the three helpers become declarations, line for line', () => {
    for (const sourceType of ['module', 'commonjs'] as const) {
      const code = oxc(sourceType)
      const result = inlineHelpers(code)
      expect(result.unknown).toEqual([])
      expect(result.code).not.toContain('@oxc-project/runtime')
      expect(result.code.split('\n').length).toBe(code.split('\n').length)
      expect(result.code).toContain('function _decorate(')
      expect(result.code).toContain('function _decorateMetadata(')
      expect(result.code).toContain('function _decorateParam(')
    }
  })

  test('the inlined output runs: metadata is recorded through Reflect.metadata', () => {
    for (const sourceType of ['module', 'commonjs'] as const) {
      const { code } = inlineHelpers(oxc(sourceType).replace('export {};', ''))
      const recorded: unknown[][] = []
      const reflect = {
        metadata: (key: unknown, value: unknown) => {
          recorded.push([key, value])
          return () => undefined
        },
      }
      const run = new Function('Reflect', 'd', `${code}\nreturn A`)
      run(reflect, () => undefined)
      expect(recorded).toContainEqual(['design:type', String])
      expect(recorded).toContainEqual(['design:paramtypes', [Number]])
    }
  })

  test('without Reflect.metadata the inlined output still runs and calls the decorators', () => {
    const { code } = inlineHelpers(oxc('commonjs').replace('export {};', ''))
    const calls: unknown[][] = []
    const run = new Function('Reflect', 'd', `${code}\nreturn A`)
    run(undefined, (...args: unknown[]) => void calls.push(args))
    expect(calls.length).toBe(3)
  })

  test('code with no helper is returned as it is', () => {
    const code = 'const a = 1\nexport { a }\n'
    expect(inlineHelpers(code)).toEqual({ code, unknown: [] })
  })

  test('a helper this file does not know stays and is named', () => {
    const code =
      'import _x from "@oxc-project/runtime/helpers/objectSpread2";\nexport const a = _x({})\n'
    expect(inlineHelpers(code)).toEqual({ code, unknown: ['objectSpread2'] })
  })

  test('a reference to the package that is not a whole-line import is named too', () => {
    const code = 'const h = require("@oxc-project/runtime/helpers/decorate").default\n'
    expect(inlineHelpers(code).unknown).toEqual(['decorate'])
  })

  test('a known helper beside an unknown one is inlined and the other is named', () => {
    const code = [
      'import _decorate from "@oxc-project/runtime/helpers/decorate";',
      'import _x from "@oxc-project/runtime/helpers/objectSpread2";',
      '_decorate([], {})',
    ].join('\n')
    const result = inlineHelpers(code)
    expect(result.unknown).toEqual(['objectSpread2'])
    expect(result.code.split('\n')[1]).toBe(code.split('\n')[1])
    expect(result.code.split('\n').length).toBe(3)
    expect(result.code).toContain('function _decorate(')
  })
})
