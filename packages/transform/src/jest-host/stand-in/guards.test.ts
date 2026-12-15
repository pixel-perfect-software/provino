import { parseSync } from 'oxc-parser'
import { transformSync } from 'oxc-transform'
import { describe, expect, test } from 'provino'
import type { EmitOptions } from '../../internal/tsconfig.ts'
import {
  type GuardProbe,
  type GuardResult,
  type ImportedDeclaration,
  type StandInGuard,
  standInGuards,
} from './guards.ts'

interface World {
  /** What a relative import's name is, by `specifier:name`; anything else is unknown. */
  readonly declarations?: Readonly<Record<string, ImportedDeclaration>>
  /** Relative specifiers with only a declaration file. */
  readonly declarationOnly?: readonly string[]
  /** Bare specifiers a tsconfig `paths` pattern makes project files. */
  readonly project?: readonly string[]
}

function check(source: string, emit: EmitOptions = {}, world: World = {}): GuardResult {
  const probe: GuardProbe = {
    classify: (specifier, name) => world.declarations?.[`${specifier}:${name}`] ?? 'unknown',
    declarationOnly: (specifier) => world.declarationOnly?.includes(specifier) ?? false,
    project: (specifier) =>
      specifier.startsWith('.') || (world.project?.includes(specifier) ?? false),
  }
  const { program } = parseSync('a.ts', source, { lang: 'ts', sourceType: 'module' })
  return standInGuards(program, emit, probe)
}

function trips(result: GuardResult, guard: StandInGuard): void {
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.guard).toBe(guard)
}

const LEGACY: EmitOptions = { experimentalDecorators: true }
const METADATA: EmitOptions = { experimentalDecorators: true, emitDecoratorMetadata: true }

describe('G1 standard decorators', () => {
  test('a decorator while experimentalDecorators is off goes to ts-jest', () => {
    trips(check('function d(...a: unknown[]) {}\n@d class A {}'), 'standard-decorators')
    trips(check('class A { @d m() {} }'), 'standard-decorators')
    trips(check('class A { m(@d p: number) {} }'), 'standard-decorators')
    trips(check('class A { @d x = 1 }', { experimentalDecorators: false }), 'standard-decorators')
  })

  test("legacy decorators are Oxc's, and a file with none is too", () => {
    expect(check('@d class A { @d m(@d p: number) {} @d x = 1 }', LEGACY).ok).toBe(true)
    expect(check('class A { m() {} }').ok).toBe(true)
  })
})

describe('G2 accessor members', () => {
  test('accessor goes to ts-jest, whatever the decorator mode', () => {
    trips(check('class A { accessor x = 1 }'), 'accessor')
    trips(check('class A { static accessor x = 1 }', LEGACY), 'accessor')
    trips(check('class A { @d accessor x = 1 }', LEGACY), 'accessor')
  })

  test('a field named accessor is none', () => {
    expect(check('class A { accessor = 1; get x() { return 1 } }').ok).toBe(true)
  })
})

describe('G3 export =', () => {
  test('export = goes to ts-jest, alone or beside other module syntax', () => {
    trips(check('const a = 1\nexport = a'), 'export-equals')
    trips(check('import { x } from "y"\nexport = x'), 'export-equals')
    trips(check('import x = require("y")\nexport = x'), 'export-equals')
  })

  test("import x = require() alone is Oxc's", () => {
    expect(check('import x = require("./x")\nexport const y = x.a').ok).toBe(true)
    expect(check('import x = require("./x")\nconsole.log(x)').ok).toBe(true)
  })
})

describe('G4 namespaces that merge', () => {
  test('two value namespaces of one name go to ts-jest', () => {
    trips(
      check('namespace N { export const a = 1 }\nnamespace N { export const b = 2 }\nexport {}'),
      'namespace',
    )
    trips(
      check('export namespace N { export const a = 1 }\nexport namespace N { export const b = 2 }'),
      'namespace',
    )
  })

  test('nested namespaces of one name merge too', () => {
    trips(
      check(
        'export namespace O { export namespace N { export const a = 1 }\n export namespace N { export const b = 2 } }',
      ),
      'namespace',
    )
    trips(
      check(
        'namespace A.B { export const x = 1 }\nnamespace A.C { export const y = 2 }\nexport {}',
      ),
      'namespace',
    )
  })

  test("a value namespace in a script file goes to ts-jest; in a module it is Oxc's", () => {
    trips(check('namespace N { export const a = 1 }'), 'namespace')
    expect(check('namespace N { export const a = 1 }\nexport {}').ok).toBe(true)
    expect(check('export namespace N { export const a = 1 }').ok).toBe(true)
  })

  test('export let and export var in a namespace go to ts-jest, export const does not', () => {
    trips(check('export namespace N { export let a = 1 }'), 'namespace')
    trips(check('export namespace N { export var a = 1 }'), 'namespace')
    expect(check('export namespace N { export const a = 1; export function f() {} }').ok).toBe(true)
  })

  test('namespaces with no values, ambient ones and a lone namespace merged with a class are fine', () => {
    expect(
      check('namespace N { export interface I {} }\nnamespace N { export type T = 1 }').ok,
    ).toBe(true)
    expect(
      check(
        'declare namespace N { const a: number }\ndeclare namespace N { const b: number }\nexport {}',
      ).ok,
    ).toBe(true)
    expect(check('declare module "x" { export const y: number }\nexport {}').ok).toBe(true)
    expect(check('export class A {}\nexport namespace A { export const x = 1 }').ok).toBe(true)
  })
})

describe('G7 declare const enum', () => {
  test('a declare const enum used as a value goes to ts-jest', () => {
    trips(check('declare const enum E { A = 1 }\nexport const x = E.A'), 'declare-const-enum')
    trips(
      check('export declare const enum E { A = 1 }\nexport const x = E.A'),
      'declare-const-enum',
    )
  })

  test("used only as a type, unused, or not declare, it is Oxc's", () => {
    expect(check('declare const enum E { A = 1 }\nexport let x: E').ok).toBe(true)
    expect(check('declare const enum E { A = 1 }\nexport {}').ok).toBe(true)
    expect(check('const enum E { A = 1 }\nexport const x = E.A').ok).toBe(true)
    expect(check('declare enum E { A }\nexport {}').ok).toBe(true)
  })

  test('a local binding of the same name is not the enum', () => {
    expect(
      check('declare const enum E { A = 1 }\nexport function f(E: { A: number }) { return E.A }')
        .ok,
    ).toBe(true)
  })
})

describe('G8 imports from a declaration file', () => {
  const world: World = { declarationOnly: ['./types'] }

  test('a value use of a name imported from a declaration-only module goes to ts-jest', () => {
    trips(
      check('import { E } from "./types"\nexport const x = E.A', {}, world),
      'declaration-only-import',
    )
    trips(
      check('import E from "./types"\nexport const x = E', {}, world),
      'declaration-only-import',
    )
    trips(
      check('import * as T from "./types"\nexport const x = T.a', {}, world),
      'declaration-only-import',
    )
    trips(check('export { E } from "./types"', {}, world), 'declaration-only-import')
    trips(check('export * from "./types"', {}, world), 'declaration-only-import')
  })

  test("types only, type-only imports and other modules are Oxc's", () => {
    expect(check('import { T } from "./types"\nexport let x: T', {}, world).ok).toBe(true)
    expect(check('import type { E } from "./types"\nexport let x: E', {}, world).ok).toBe(true)
    expect(check('import { type E } from "./types"\nexport let x: E', {}, world).ok).toBe(true)
    expect(check('export type { E } from "./types"', {}, world).ok).toBe(true)
    expect(check('import { E } from "./other"\nexport const x = E.A', {}, world).ok).toBe(true)
    expect(check('import { E } from "pkg"\nexport const x = E.A', {}, world).ok).toBe(true)
  })

  test('only relative specifiers are probed', () => {
    const asked: string[] = []
    const { program } = parseSync('a.ts', 'import { E } from "pkg"\nimport { F } from "./f"\nF', {
      lang: 'ts',
      sourceType: 'module',
    })
    standInGuards(
      program,
      {},
      {
        classify: () => 'unknown',
        project: () => false,
        declarationOnly(specifier) {
          asked.push(specifier)
          return false
        },
      },
    )
    expect(asked).toEqual(['./f'])
  })

  test('a value use shadowed by a local binding is none', () => {
    expect(
      check('import { E } from "./types"\nexport function f(E: number) { return E }', {}, world).ok,
    ).toBe(true)
  })
})

describe('G5 decorator metadata over a type Oxc must guess', () => {
  const world: World = {
    declarations: {
      './k:Klass': 'class',
      './k:Iface': 'interface',
      './k:En': 'enum',
      './k:Alias': 'alias',
      './k:default': 'class',
    },
  }
  const property = (type: string, imports = ''): string =>
    `${imports}\nexport class A { @d x!: ${type} }`

  test('keyword, literal, array, tuple, function and literal-object types stay native', () => {
    for (const type of [
      'string',
      'number',
      'boolean',
      'any',
      'unknown',
      'void',
      'null',
      'undefined',
      'symbol',
      'bigint',
      'object',
      '"a"',
      '1',
      'true',
      'string[]',
      '[number, string]',
      '() => void',
      '{ a: number }',
      'string | number',
      '"a" | "b"',
      'string | null',
      'readonly string[]',
      'typeof globalThis',
    ]) {
      expect(check(property(type), METADATA, world).ok).toBe(true)
    }
  })

  test('the built-in constructors and unresolved names stay native', () => {
    for (const type of [
      'String',
      'Number',
      'Boolean',
      'Object',
      'Array<number>',
      'Promise<number>',
      'Date',
      'Map<string, number>',
      'Set<string>',
      'Function',
      'Symbol',
      'BigInt',
      'Uint8Array',
      'Record<string, number>',
    ]) {
      expect(check(property(type), METADATA, world).ok).toBe(true)
    }
  })

  test('a class or interface in the file stays native', () => {
    expect(check(`class K {}\n${property('K')}`, METADATA).ok).toBe(true)
    expect(check(`interface I {}\n${property('I')}`, METADATA).ok).toBe(true)
    expect(check(`declare class K {}\n${property('K')}`, METADATA).ok).toBe(true)
  })

  test('an enum or a type alias in the file goes to ts-jest', () => {
    trips(check(`enum E { A }\n${property('E')}`, METADATA), 'metadata')
    trips(check(`const enum E { A }\n${property('E')}`, METADATA), 'metadata')
    trips(check(`type T = string\n${property('T')}`, METADATA), 'metadata')
    trips(check(`type T = K\nclass K {}\n${property('T')}`, METADATA), 'metadata')
  })

  test('an import from a relative module is read through the probe', () => {
    const named = (name: string): string => property(name, `import { ${name} } from "./k"`)
    expect(check(named('Klass'), METADATA, world).ok).toBe(true)
    expect(check(named('Iface'), METADATA, world).ok).toBe(true)
    trips(check(named('En'), METADATA, world), 'metadata')
    trips(check(named('Alias'), METADATA, world), 'metadata')
    trips(check(named('Nowhere'), METADATA, world), 'metadata')
  })

  test('an import is read by the name it was exported under, a default and a namespace member too', () => {
    expect(
      check(property('Local', 'import { Klass as Local } from "./k"'), METADATA, world).ok,
    ).toBe(true)
    trips(
      check(property('Local', 'import { En as Local } from "./k"'), METADATA, world),
      'metadata',
    )
    expect(check(property('Local', 'import Local from "./k"'), METADATA, world).ok).toBe(true)
    expect(check(property('ns.Klass', 'import * as ns from "./k"'), METADATA, world).ok).toBe(true)
    trips(check(property('ns.En', 'import * as ns from "./k"'), METADATA, world), 'metadata')
  })

  test('a type-only import of a relative module is read like a value import; only an interface is safe', () => {
    trips(check(property('En', 'import type { En } from "./k"'), METADATA, world), 'metadata')
    trips(check(property('En', 'import { type En } from "./k"'), METADATA, world), 'metadata')
    // A class imported only as a type is `Function` in tsc, and Oxc has no value to name.
    trips(check(property('Klass', 'import type { Klass } from "./k"'), METADATA, world), 'metadata')
    trips(check(property('Klass', 'import { type Klass } from "./k"'), METADATA, world), 'metadata')
    expect(check(property('Iface', 'import type { Iface } from "./k"'), METADATA, world).ok).toBe(
      true,
    )
    expect(check(property('Iface', 'import { type Iface } from "./k"'), METADATA, world).ok).toBe(
      true,
    )
  })

  test('a package import stays native', () => {
    expect(check(property('Dep', 'import type { Dep } from "pkg"'), METADATA, world).ok).toBe(true)
    expect(check(property('Dep', 'import { Dep } from "pkg"'), METADATA, world).ok).toBe(true)
    expect(check(property('ns.Dep', 'import * as ns from "pkg"'), METADATA, world).ok).toBe(true)
  })

  test('a union or intersection that holds a reference goes to ts-jest', () => {
    const imports = 'import { Klass } from "./k"'
    trips(check(property('Klass | undefined', imports), METADATA, world), 'metadata')
    trips(check(property('Klass & { a: 1 }', imports), METADATA, world), 'metadata')
    trips(check(property('(Klass | null)', imports), METADATA, world), 'metadata')
  })

  test('constructor parameters of a decorated class, method parameters and returns, and accessors are read', () => {
    const imports = 'import { En } from "./k"\n'
    trips(check(`${imports}@d class A { constructor(a: En) {} }`, METADATA, world), 'metadata')
    trips(check(`${imports}class A { constructor(@d a: En) {} }`, METADATA, world), 'metadata')
    trips(check(`${imports}class A { @d m(a: En) {} }`, METADATA, world), 'metadata')
    trips(check(`${imports}class A { @d m(): En { return 0 } }`, METADATA, world), 'metadata')
    trips(check(`${imports}class A { @d get g(): En { return 0 } }`, METADATA, world), 'metadata')
    trips(
      check(`${imports}class A { constructor(@d public a: En = 0) {} }`, METADATA, world),
      'metadata',
    )
  })

  test('types nobody decorates are not read', () => {
    const imports = 'import { En } from "./k"\n'
    expect(
      check(
        `${imports}class A { x!: En; m(a: En): En { return a } constructor(a: En) {} }`,
        METADATA,
        world,
      ).ok,
    ).toBe(true)
    expect(check(`${imports}class A { @d y!: string; z!: En }`, METADATA, world).ok).toBe(true)
  })

  test('nothing is read without emitDecoratorMetadata', () => {
    expect(check(`enum E { A }\n${property('E')}`, LEGACY).ok).toBe(true)
    const off = { experimentalDecorators: true, emitDecoratorMetadata: false }
    expect(check(`enum E { A }\n${property('E')}`, off).ok).toBe(true)
  })
})

describe('G5 qualified names, unresolved names and paths', () => {
  const property = (type: string, before = ''): string =>
    `${before}\nexport class A { @d x!: ${type} }`

  test('a name through a local namespace is read by what it is there', () => {
    const decls =
      'namespace Ns { export enum Color { Red } export class K {} export interface I {} }'
    trips(check(property('Ns.Color', decls), METADATA), 'metadata')
    expect(check(property('Ns.K', decls), METADATA).ok).toBe(true)
    expect(check(property('Ns.I', decls), METADATA).ok).toBe(true)
    trips(check(property('Ns.Missing', decls), METADATA), 'metadata')
    trips(check(property('Other.Color', decls), METADATA), 'metadata')
  })

  test('nested and dotted namespaces are read, and merged blocks are one', () => {
    const nested = 'namespace A { export namespace B { export enum E { X } } }'
    trips(check(property('A.B.E', nested), METADATA), 'metadata')
    const dotted = 'namespace A.B { export class K {} }'
    expect(check(property('A.B.K', dotted), METADATA).ok).toBe(true)
    const merged = 'declare namespace A { class K {} }\ndeclare namespace A { enum E { X } }'
    expect(check(property('A.K', merged), METADATA).ok).toBe(true)
    trips(check(property('A.E', merged), METADATA), 'metadata')
  })

  test('a bare name that is neither declared nor imported goes to ts-jest, a built-in or a type parameter does not', () => {
    trips(check(property('Elsewhere'), METADATA), 'metadata')
    trips(check(property('Window'), METADATA), 'metadata')
    expect(check(property('Date'), METADATA).ok).toBe(true)
    expect(check(property('Promise<number>'), METADATA).ok).toBe(true)
    expect(check('export class A<T> { @d x!: T }', METADATA).ok).toBe(true)
  })

  test('a bare import a tsconfig paths pattern names is a project file, read like a relative one', () => {
    const world: World = {
      project: ['@app/k'],
      declarations: { '@app/k:En': 'enum', '@app/k:Klass': 'class' },
    }
    trips(check(property('En', 'import { En } from "@app/k"'), METADATA, world), 'metadata')
    trips(check(property('Gone', 'import { Gone } from "@app/k"'), METADATA, world), 'metadata')
    expect(check(property('Klass', 'import { Klass } from "@app/k"'), METADATA, world).ok).toBe(
      true,
    )
    // A real package is not read (DV263).
    expect(check(property('En', 'import { En } from "@app/other"'), METADATA, world).ok).toBe(true)
  })

  test('an interface that shares its name with a variable or function is not known', () => {
    trips(check(property('Foo', 'interface Foo {}\nconst Foo = 1'), METADATA), 'metadata')
    trips(check(property('Foo', 'interface Foo {}\nfunction Foo() {}'), METADATA), 'metadata')
    trips(
      check(property('Foo', 'declare const Foo: number\ninterface Foo {}'), METADATA),
      'metadata',
    )
    expect(check(property('Foo', 'interface Foo {}\nclass Foo {}'), METADATA).ok).toBe(true)
    expect(check(property('Foo', 'interface Foo {}'), METADATA).ok).toBe(true)
  })
})

describe('const enums imported from a project module', () => {
  const world: World = {
    declarations: { './consts:E': 'const-enum', './consts:Plain': 'enum', './consts:C': 'class' },
    project: ['@app/consts'],
  }
  const use = 'export const x = E.A'

  test('a value use of a const enum import goes to ts-jest', () => {
    trips(check(`import { E } from "./consts"\n${use}`, {}, world), 'const-enum-import')
    trips(
      check(`import { E as F } from "./consts"\nexport const x = F.A`, {}, world),
      'const-enum-import',
    )
    trips(
      check(`import * as ns from "./consts"\nexport const x = ns.E.A`, {}, world),
      'const-enum-import',
    )
    trips(
      check(
        `import { E } from "@app/consts"\n${use}`,
        {},
        { ...world, declarations: { '@app/consts:E': 'const-enum' } },
      ),
      'const-enum-import',
    )
  })

  test('preserveConstEnums and isolatedModules keep the enum object, so they do not trip', () => {
    const source = `import { E } from "./consts"\n${use}`
    expect(check(source, { preserveConstEnums: true }, world).ok).toBe(true)
    expect(check(source, { isolatedModules: true }, world).ok).toBe(true)
  })

  test('a type use, a plain enum, a class and a package are none', () => {
    expect(check('import { E } from "./consts"\nexport let x: E', {}, world).ok).toBe(true)
    expect(check('import type { E } from "./consts"\nexport let x: E', {}, world).ok).toBe(true)
    expect(check('import { Plain } from "./consts"\nexport const x = Plain.A', {}, world).ok).toBe(
      true,
    )
    expect(check('import { C } from "./consts"\nexport const x = new C()', {}, world).ok).toBe(true)
    expect(check(`import { E } from "pkg"\n${use}`, {}, world).ok).toBe(true)
    expect(
      check(
        `import { E } from "./consts"\nexport function f(E: { A: number }) { return E.A }`,
        {},
        world,
      ).ok,
    ).toBe(true)
  })
})

describe('G7 const enums in ambient module bodies', () => {
  test('declare global holds enums read by their own name', () => {
    trips(
      check('declare global { const enum E { A = 1 } }\nexport const x = E.A'),
      'declare-const-enum',
    )
    expect(check('declare global { const enum E { A = 1 } }\nexport let x: E').ok).toBe(true)
  })

  test('declare namespace holds enums read through the namespace name', () => {
    trips(
      check('declare namespace N { const enum E { A = 1 } }\nexport const x = N.E.A'),
      'declare-const-enum',
    )
    trips(
      check(
        'declare namespace N { namespace M { const enum E { A = 1 } } }\nexport const x = N.M.E.A',
      ),
      'declare-const-enum',
    )
    trips(
      check('namespace N { export declare const enum E { A = 1 } }\nexport const x = N.E.A'),
      'declare-const-enum',
    )
    expect(check('declare namespace N { enum E { A } }\nexport const x = N.E.A').ok).toBe(true)
    expect(check('declare namespace N { const enum E { A = 1 } }\nexport let x: N.E').ok).toBe(true)
  })

  test("declare module 'x' holds enums read through an import of x", () => {
    const ambient = "declare module 'x' { export const enum E { A = 1 } }\n"
    trips(check(`${ambient}import { E } from 'x'\nexport const y = E.A`), 'const-enum-import')
    expect(check(`${ambient}import { E } from 'x'\nexport let y: E`).ok).toBe(true)
    expect(check(`${ambient}import { E } from 'y'\nexport const y = E.A`).ok).toBe(true)
  })
})

describe('decorated members in tsc order', () => {
  test('a decorated static member before a decorated instance member goes to ts-jest', () => {
    trips(check('class A { @d static s() {} @d m() {} }', LEGACY), 'decorator-order')
    trips(check('class A { @d static s = 1; @d x = 2 }', LEGACY), 'decorator-order')
    trips(check('class A { @d static s() {} m(@d p: number) {} }', LEGACY), 'decorator-order')
    trips(
      check('const B = class { @d static s() {} @d get g() { return 1 } }', LEGACY),
      'decorator-order',
    )
  })

  test('instance first, one kind alone and undecorated members are none', () => {
    expect(check('class A { @d m() {} @d static s() {} }', LEGACY).ok).toBe(true)
    expect(check('class A { @d static s() {} @d static t() {} }', LEGACY).ok).toBe(true)
    expect(check('class A { @d static s() {} m() {} }', LEGACY).ok).toBe(true)
    expect(check('class A { static s() {} @d m() {} }', LEGACY).ok).toBe(true)
  })
})

describe('order and reasons', () => {
  test('a result names the guard and says why', () => {
    const result = check('class A { accessor x = 1 }')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('accessor')
  })

  test('a file with nothing special passes', () => {
    expect(check('export const a: number = 1\nexport class B { x = 1 }').ok).toBe(true)
  })
})

// What each guard rests on: Oxc 0.159's output for the syntax, read by running it.
describe('premises: what Oxc does with the syntax the guards send away', () => {
  const emit = (source: string): { code: string; errors: string[] } => {
    const result = transformSync('a.ts', source, {
      lang: 'ts',
      sourceType: 'module',
      target: 'esnext',
    })
    return { code: result.code, errors: result.errors.map((error) => error.message) }
  }

  test('export = is module.exports, beside module syntax too (G3)', () => {
    expect(emit('const a = 1\nexport = a').code).toContain('module.exports = a;')
    expect(emit('import { x } from "y"\nexport = x').code).toMatch(
      /import \{ x \} from "y";[\s\S]*module\.exports = x;/,
    )
  })

  test('import x = require() is a require call and stays one beside module syntax (G3)', () => {
    expect(emit('import x = require("./x")\nexport const y = x.a').code).toContain(
      'const x = require("./x");',
    )
  })

  test('standard decorators and accessor are left as written (G1, G2)', () => {
    expect(emit('@d class A { @d m() {} accessor z = 1 }').code).toMatch(
      /@d class A[\s\S]*accessor z = 1/,
    )
  })

  test('two namespaces of one name get a scope each, and a non-const export is an error (G4)', () => {
    const merged = emit(
      'namespace N { export const a = 1 }\nnamespace N { export const b = 2 }\nexport {}',
    )
    expect(merged.code).toContain('(function(_N) {')
    expect(merged.code).toContain('(function(_N2) {')
    expect(emit('export namespace N { export let a = 1 }').errors.join()).toContain(
      'Namespaces exporting non-const',
    )
  })

  test('an ambient const enum is dropped and its uses stay (G7)', () => {
    const { code } = emit('declare const enum E { A = 1 }\nexport const x = E.A')
    expect(code).not.toContain('enum')
    expect(code).toContain('E.A')
  })

  test('an imported name that is only a type is read as a value (G8)', () => {
    expect(emit('import { E } from "./types"\nexport const x = E.A').code).toContain(
      'import { E } from "./types";',
    )
    expect(emit('import { T } from "./types"\nexport let x: T').code).not.toContain('./types')
  })
})
