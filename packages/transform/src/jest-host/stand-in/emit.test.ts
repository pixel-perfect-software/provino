import { transformSync } from 'oxc-transform'
import { describe, expect, test } from 'provino'
import ts from 'typescript'
import type { EmitOptions } from '../../internal/tsconfig.ts'
import { standInDefinesFields, standInOxcOptions } from './emit.ts'

const TS = { lang: 'ts', sourceType: 'module' } as const
const TSX = { lang: 'tsx', sourceType: 'module' } as const

function options(emit: EmitOptions, route: typeof TS | typeof TSX = TS) {
  return standInOxcOptions(route, emit)
}

describe('target and useDefineForClassFields', () => {
  test('an unset target is ES2015, as ts-jest sets it, so fields are assigned', () => {
    expect(standInDefinesFields({})).toBe(false)
    expect(options({}).assumptions).toEqual({ setPublicClassFields: true })
    expect(options({}).typescript).toMatchObject({ removeClassFieldsWithoutInitializer: true })
  })

  test('a target of ES2022 or later, or ESNext, defines fields', () => {
    for (const target of ['es2022', 'ES2022', 'esnext', 'es2023', 'ES2025']) {
      expect(standInDefinesFields({ target })).toBe(true)
    }
    expect(options({ target: 'es2022' }).assumptions).toBeUndefined()
  })

  test('ES6, ES5 and ES2015 to ES2021 assign fields', () => {
    for (const target of ['es6', 'ES6', 'es5', 'es3', 'es2015', 'es2020', 'ES2021']) {
      expect(standInDefinesFields({ target })).toBe(false)
    }
  })

  test('an explicit useDefineForClassFields wins over the target', () => {
    expect(standInDefinesFields({ target: 'es5', useDefineForClassFields: true })).toBe(true)
    expect(standInDefinesFields({ target: 'esnext', useDefineForClassFields: false })).toBe(false)
  })

  test('nothing is lowered whatever the target', () => {
    expect(options({ target: 'es5' }).target).toBe('esnext')
  })

  test('with fields assigned, a base-class setter runs; with fields defined it does not', () => {
    const source = [
      'class Base { set x(v: number) { (globalThis as any).seen = v } }',
      'export class Child extends Base { x = 5 }',
    ].join('\n')
    const assigned = transformSync('a.ts', source, options({ target: 'es2015' })).code
    const defined = transformSync('a.ts', source, options({ target: 'es2022' })).code
    expect(assigned).toMatch(/this\.x = 5/)
    expect(defined).toMatch(/\bx = 5/)
    expect(defined).not.toMatch(/this\.x = 5/)
  })
})

describe('jsx', () => {
  test('react is classic with the factory and fragment, and no development helpers', () => {
    expect(options({ jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Frag' }, TSX).jsx).toEqual(
      {
        runtime: 'classic',
        development: false,
        pragma: 'h',
        pragmaFrag: 'Frag',
      },
    )
    expect(options({ jsx: 'react' }, TSX).jsx).toEqual({ runtime: 'classic', development: false })
  })

  test('react-jsx is automatic with the import source, development off', () => {
    expect(options({ jsx: 'react-jsx', jsxImportSource: 'preact' }, TSX).jsx).toEqual({
      runtime: 'automatic',
      development: false,
      importSource: 'preact',
    })
  })

  test('react-jsxdev is automatic with development on', () => {
    expect(options({ jsx: 'react-jsxdev' }, TSX).jsx).toEqual({
      runtime: 'automatic',
      development: true,
    })
  })

  test('the classic output carries no __source or __self', () => {
    const code = transformSync(
      'a.tsx',
      'export const a = <div />',
      options({ jsx: 'react' }, TSX),
    ).code
    expect(code).toContain('React.createElement("div"')
    expect(code).not.toContain('__source')
    expect(code).not.toContain('__self')
  })
})

describe('decorators and imports', () => {
  test('experimentalDecorators is the legacy form, with metadata on request', () => {
    // `strictNullChecks` is always passed: Oxc's own default (on) is not tsc's without `strict`.
    expect(options({ experimentalDecorators: true }).decorator).toEqual({
      legacy: true,
      emitDecoratorMetadata: false,
      strictNullChecks: false,
    })
    expect(
      options({ experimentalDecorators: true, emitDecoratorMetadata: true }).decorator,
    ).toEqual({ legacy: true, emitDecoratorMetadata: true, strictNullChecks: false })
  })

  test('strictNullChecks always reaches the decorator metadata: the option, else strict, else off', () => {
    const decorated = { experimentalDecorators: true, emitDecoratorMetadata: true }
    expect(options({ ...decorated, strictNullChecks: false }).decorator).toMatchObject({
      strictNullChecks: false,
    })
    expect(options({ ...decorated, strictNullChecks: true }).decorator).toMatchObject({
      strictNullChecks: true,
    })
    expect(options({ ...decorated, strict: true }).decorator).toMatchObject({
      strictNullChecks: true,
    })
    expect(
      options({ ...decorated, strict: true, strictNullChecks: false }).decorator,
    ).toMatchObject({ strictNullChecks: false })
    // Oxc's own default is on, tsc's is off without strict: never leave it to the default.
    expect(options(decorated).decorator).toMatchObject({ strictNullChecks: false })
  })

  test('the metadata of a nullable type is the one tsc writes, with strictNullChecks on and off', () => {
    const source =
      'declare const d: PropertyDecorator\nexport class A { @d x!: string | undefined }\n'
    for (const strict of [true, false]) {
      const oxc = transformSync(
        'a.ts',
        source,
        options({
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          strictNullChecks: strict,
        }),
      ).code
      const tsc = ts.transpileModule(source, {
        compilerOptions: {
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          strictNullChecks: strict,
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
        },
      }).outputText
      const metadata = (code: string): string | undefined => /design:type", (\w+)/.exec(code)?.[1]
      expect(metadata(oxc)).toBe(metadata(tsc))
    }
  })

  test('without experimentalDecorators there is no decorator option', () => {
    expect(options({ emitDecoratorMetadata: true }).decorator).toBeUndefined()
  })

  test('verbatimModuleSyntax and preserveValueImports keep value imports', () => {
    expect(options({}).typescript).toMatchObject({ onlyRemoveTypeImports: false })
    expect(options({ verbatimModuleSyntax: true }).typescript).toMatchObject({
      onlyRemoveTypeImports: true,
    })
    expect(options({ preserveValueImports: true }).typescript).toMatchObject({
      onlyRemoveTypeImports: true,
    })
  })

  test('a const enum stays a runtime object (optimizeConstEnums is left off)', () => {
    const code = transformSync('a.ts', 'export const enum E { A = 1 }', options({})).code
    expect(code).toMatch(/E\[E\["A"\] = 1\]|A: 1|"A"/)
  })

  test('options that change no emit are left out', () => {
    const emit: EmitOptions = { esModuleInterop: true, strict: true, allowJs: true }
    expect(options(emit)).toEqual(options({}))
  })
})

describe('reactNamespace', () => {
  const emit = (compilerOptions: ts.CompilerOptions, oxc: EmitOptions): [string, string] => {
    const source = 'export const a = <div>x</div>\nexport const b = <>y</>\n'
    return [
      transformSync('a.tsx', source, options(oxc, TSX)).code,
      ts.transpileModule(source, {
        fileName: 'a.tsx',
        compilerOptions: {
          jsx: ts.JsxEmit.React,
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
          ...compilerOptions,
        },
      }).outputText,
    ]
  }

  test('names the object of the default factory and fragment, as tsc does', () => {
    const [oxc, tsc] = emit(
      { reactNamespace: 'Preact' },
      { jsx: 'react', reactNamespace: 'Preact' },
    )
    expect(tsc).toContain('Preact.createElement("div"')
    expect(tsc).toContain('Preact.createElement(Preact.Fragment')
    expect(oxc).toContain('Preact.createElement("div"')
    expect(oxc).toContain('Preact.createElement(Preact.Fragment')
  })

  test('a jsxFactory and jsxFragmentFactory win over it', () => {
    const [oxc] = emit(
      {},
      { jsx: 'react', reactNamespace: 'Preact', jsxFactory: 'h', jsxFragmentFactory: 'Frag' },
    )
    expect(oxc).toContain('h("div"')
    expect(oxc).toContain('h(Frag')
  })
})
