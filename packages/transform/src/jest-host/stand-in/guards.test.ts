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

function passes(result: GuardResult): void {
  expect(result).toEqual({ ok: true })
}

function trips(result: GuardResult, guard: StandInGuard): void {
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.guard).toBe(guard)
}

const LEGACY: EmitOptions = { experimentalDecorators: true }
const METADATA: EmitOptions = { experimentalDecorators: true, emitDecoratorMetadata: true }

describe('standard decorators', () => {
  test('a decorator while experimentalDecorators is off goes to ts-jest', () => {
    trips(check('function d(...a: unknown[]) {}\n@d class A {}'), 'standard-decorators')
    trips(check('class A { @d m() {} }'), 'standard-decorators')
    trips(check('class A { m(@d p: number) {} }'), 'standard-decorators')
    trips(check('class A { @d x = 1 }', { experimentalDecorators: false }), 'standard-decorators')
  })

  test("legacy decorators are Oxc's, and a file with none is too", () => {
    passes(check('@d class A { @d m(@d p: number) {} @d x = 1 }', LEGACY))
    passes(check('class A { m() {} }'))
  })
})

describe('accessor members', () => {
  test('accessor goes to ts-jest, whatever the decorator mode', () => {
    trips(check('class A { accessor x = 1 }'), 'accessor')
    trips(check('class A { static accessor x = 1 }', LEGACY), 'accessor')
    trips(check('class A { @d accessor x = 1 }', LEGACY), 'accessor')
  })

  test('a field named accessor is none', () => {
    passes(check('class A { accessor = 1; get x() { return 1 } }'))
  })
})

describe('export =', () => {
  test('export = goes to ts-jest, alone or beside other module syntax', () => {
    trips(check('const a = 1\nexport = a'), 'export-equals')
    trips(check('import { x } from "y"\nexport = x'), 'export-equals')
    trips(check('import x = require("y")\nexport = x'), 'export-equals')
  })

  test("import x = require() alone is Oxc's", () => {
    passes(check('import x = require("./x")\nexport const y = x.a'))
    passes(check('import x = require("./x")\nconsole.log(x)'))
  })
})

describe('namespaces that merge', () => {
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
    passes(check('namespace N { export const a = 1 }\nexport {}'))
    passes(check('export namespace N { export const a = 1 }'))
  })

  test('export let and export var in a namespace go to ts-jest, export const does not', () => {
    trips(check('export namespace N { export let a = 1 }'), 'namespace')
    trips(check('export namespace N { export var a = 1 }'), 'namespace')
    passes(check('export namespace N { export const a = 1; export function f() {} }'))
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
    passes(check('declare module "x" { export const y: number }\nexport {}'))
    passes(check('export class A {}\nexport namespace A { export const x = 1 }'))
  })
})

describe('declare const enum', () => {
  test('a declare const enum used as a value goes to ts-jest', () => {
    trips(check('declare const enum E { A = 1 }\nexport const x = E.A'), 'declare-const-enum')
    trips(
      check('export declare const enum E { A = 1 }\nexport const x = E.A'),
      'declare-const-enum',
    )
  })

  test("used only as a type, unused, or not declare, it is Oxc's", () => {
    passes(check('declare const enum E { A = 1 }\nexport let x: E'))
    passes(check('declare const enum E { A = 1 }\nexport {}'))
    passes(check('const enum E { A = 1 }\nexport const x = E.A'))
    passes(check('declare enum E { A }\nexport {}'))
  })

  test('a local binding of the same name is not the enum', () => {
    expect(
      check('declare const enum E { A = 1 }\nexport function f(E: { A: number }) { return E.A }')
        .ok,
    ).toBe(true)
  })
})

describe('imports from a declaration file', () => {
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
    passes(check('import { T } from "./types"\nexport let x: T', {}, world))
    passes(check('import type { E } from "./types"\nexport let x: E', {}, world))
    passes(check('import { type E } from "./types"\nexport let x: E', {}, world))
    passes(check('export type { E } from "./types"', {}, world))
    passes(check('import { E } from "./other"\nexport const x = E.A', {}, world))
    passes(check('import { E } from "pkg"\nexport const x = E.A', {}, world))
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

describe('decorator metadata over a type Oxc must guess', () => {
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
      passes(check(property(type), METADATA, world))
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
      passes(check(property(type), METADATA, world))
    }
  })

  test('a class or interface in the file stays native', () => {
    passes(check(`class K {}\n${property('K')}`, METADATA))
    passes(check(`interface I {}\n${property('I')}`, METADATA))
    passes(check(`declare class K {}\n${property('K')}`, METADATA))
  })

  test('an enum or a type alias in the file goes to ts-jest', () => {
    trips(check(`enum E { A }\n${property('E')}`, METADATA), 'metadata')
    trips(check(`const enum E { A }\n${property('E')}`, METADATA), 'metadata')
    trips(check(`type T = string\n${property('T')}`, METADATA), 'metadata')
    trips(check(`type T = K\nclass K {}\n${property('T')}`, METADATA), 'metadata')
  })

  test('an import from a relative module is read through the probe', () => {
    const named = (name: string): string => property(name, `import { ${name} } from "./k"`)
    passes(check(named('Klass'), METADATA, world))
    passes(check(named('Iface'), METADATA, world))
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
    passes(check(property('Local', 'import Local from "./k"'), METADATA, world))
    passes(check(property('ns.Klass', 'import * as ns from "./k"'), METADATA, world))
    trips(check(property('ns.En', 'import * as ns from "./k"'), METADATA, world), 'metadata')
  })

  test('a type-only import of a relative module is read like a value import; only an interface is safe', () => {
    trips(check(property('En', 'import type { En } from "./k"'), METADATA, world), 'metadata')
    trips(check(property('En', 'import { type En } from "./k"'), METADATA, world), 'metadata')
    // A class imported only as a type is `Function` in tsc, and Oxc has no value to name.
    trips(check(property('Klass', 'import type { Klass } from "./k"'), METADATA, world), 'metadata')
    trips(check(property('Klass', 'import { type Klass } from "./k"'), METADATA, world), 'metadata')
    passes(check(property('Iface', 'import type { Iface } from "./k"'), METADATA, world))
    passes(check(property('Iface', 'import { type Iface } from "./k"'), METADATA, world))
  })

  test('a package import stays native', () => {
    passes(check(property('Dep', 'import type { Dep } from "pkg"'), METADATA, world))
    passes(check(property('Dep', 'import { Dep } from "pkg"'), METADATA, world))
    passes(check(property('ns.Dep', 'import * as ns from "pkg"'), METADATA, world))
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
    passes(check(`${imports}class A { @d y!: string; z!: En }`, METADATA, world))
  })

  test('nothing is read without emitDecoratorMetadata', () => {
    passes(check(`enum E { A }\n${property('E')}`, LEGACY))
    const off = { experimentalDecorators: true, emitDecoratorMetadata: false }
    passes(check(`enum E { A }\n${property('E')}`, off))
  })
})

describe('qualified names, unresolved names and paths', () => {
  const property = (type: string, before = ''): string =>
    `${before}\nexport class A { @d x!: ${type} }`

  test('a name through a local namespace is read by what it is there', () => {
    const decls =
      'namespace Ns { export enum Color { Red } export class K {} export interface I {} }'
    trips(check(property('Ns.Color', decls), METADATA), 'metadata')
    passes(check(property('Ns.K', decls), METADATA))
    passes(check(property('Ns.I', decls), METADATA))
    trips(check(property('Ns.Missing', decls), METADATA), 'metadata')
    trips(check(property('Other.Color', decls), METADATA), 'metadata')
  })

  test('nested and dotted namespaces are read, and merged blocks are one', () => {
    const nested = 'namespace A { export namespace B { export enum E { X } } }'
    trips(check(property('A.B.E', nested), METADATA), 'metadata')
    const dotted = 'namespace A.B { export class K {} }'
    passes(check(property('A.B.K', dotted), METADATA))
    const merged = 'declare namespace A { class K {} }\ndeclare namespace A { enum E { X } }'
    passes(check(property('A.K', merged), METADATA))
    trips(check(property('A.E', merged), METADATA), 'metadata')
  })

  test('a bare name that is neither declared nor imported goes to ts-jest, a built-in or a type parameter does not', () => {
    trips(check(property('Elsewhere'), METADATA), 'metadata')
    trips(check(property('Window'), METADATA), 'metadata')
    passes(check(property('Date'), METADATA))
    passes(check(property('Promise<number>'), METADATA))
    passes(check('export class A<T> { @d x!: T }', METADATA))
  })

  test('a bare import a tsconfig paths pattern names is a project file, read like a relative one', () => {
    const world: World = {
      project: ['@app/k'],
      declarations: { '@app/k:En': 'enum', '@app/k:Klass': 'class' },
    }
    trips(check(property('En', 'import { En } from "@app/k"'), METADATA, world), 'metadata')
    trips(check(property('Gone', 'import { Gone } from "@app/k"'), METADATA, world), 'metadata')
    passes(check(property('Klass', 'import { Klass } from "@app/k"'), METADATA, world))
    // A real package is not read (DV263).
    passes(check(property('En', 'import { En } from "@app/other"'), METADATA, world))
  })

  test('an interface that shares its name with a variable or function is not known', () => {
    trips(check(property('Foo', 'interface Foo {}\nconst Foo = 1'), METADATA), 'metadata')
    trips(check(property('Foo', 'interface Foo {}\nfunction Foo() {}'), METADATA), 'metadata')
    trips(
      check(property('Foo', 'declare const Foo: number\ninterface Foo {}'), METADATA),
      'metadata',
    )
    passes(check(property('Foo', 'interface Foo {}\nclass Foo {}'), METADATA))
    passes(check(property('Foo', 'interface Foo {}'), METADATA))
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
    passes(check(source, { preserveConstEnums: true }, world))
    passes(check(source, { isolatedModules: true }, world))
  })

  test('a type use, a plain enum, a class and a package are none', () => {
    passes(check('import { E } from "./consts"\nexport let x: E', {}, world))
    passes(check('import type { E } from "./consts"\nexport let x: E', {}, world))
    passes(check('import { Plain } from "./consts"\nexport const x = Plain.A', {}, world))
    passes(check('import { C } from "./consts"\nexport const x = new C()', {}, world))
    passes(check(`import { E } from "pkg"\n${use}`, {}, world))
    passes(
      check(
        `import { E } from "./consts"\nexport function f(E: { A: number }) { return E.A }`,
        {},
        world,
      ),
    )
  })
})

describe('const enums in ambient module bodies', () => {
  test('declare global holds enums read by their own name', () => {
    trips(
      check('declare global { const enum E { A = 1 } }\nexport const x = E.A'),
      'declare-const-enum',
    )
    passes(check('declare global { const enum E { A = 1 } }\nexport let x: E'))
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
    passes(check('declare namespace N { enum E { A } }\nexport const x = N.E.A'))
    passes(check('declare namespace N { const enum E { A = 1 } }\nexport let x: N.E'))
  })

  test("declare module 'x' holds enums read through an import of x", () => {
    const ambient = "declare module 'x' { export const enum E { A = 1 } }\n"
    trips(check(`${ambient}import { E } from 'x'\nexport const y = E.A`), 'const-enum-import')
    passes(check(`${ambient}import { E } from 'x'\nexport let y: E`))
    passes(check(`${ambient}import { E } from 'y'\nexport const y = E.A`))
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
    passes(check('class A { @d m() {} @d static s() {} }', LEGACY))
    passes(check('class A { @d static s() {} @d static t() {} }', LEGACY))
    passes(check('class A { @d static s() {} m() {} }', LEGACY))
    passes(check('class A { static s() {} @d m() {} }', LEGACY))
  })
})

describe('order and reasons', () => {
  test('a result names the guard and says why', () => {
    const result = check('class A { accessor x = 1 }')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('accessor')
  })

  test('a file with nothing special passes', () => {
    passes(check('export const a: number = 1\nexport class B { x = 1 }'))
  })
})

// What each guard rests on: Oxc 0.163's output for the syntax, read by running it.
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

const VERBATIM: EmitOptions = { verbatimModuleSyntax: true }
const PRESERVE: EmitOptions = { preserveValueImports: true }

describe('code before an import', () => {
  test('a statement that runs above the last import goes to ts-jest', () => {
    for (const source of [
      "globalThis.FEATURE_FLAG = true\nimport './reads-flag'",
      "import a from './a'\nconsole.log(a)\nimport b from './b'\nb()",
      "class A {}\nimport './x'",
      "enum E { A }\nimport './x'",
      "const x = 1\nimport './x'",
      "namespace N { export const a = 1 }\nimport './x'",
      "export const x = 1\nimport './x'",
      "export default class {}\nimport './x'",
      "export default 1\nexport * from './x'",
      "export enum E { A }\nimport './x'",
      "setup()\nexport { a } from './a'",
      "import A = N.B\nimport './x'",
      "import x = require('./x')\nimport './y'",
      "export import x = require('./x')\nimport './y'",
      "setup()\nimport a from './a'\nconsole.log(a)",
    ]) {
      trips(check(source), 'code-before-import')
    }
  })

  test('code after the last import, and statements that run nothing, pass', () => {
    for (const source of [
      "import a from './a'\nglobalThis.X = a",
      "import './a'\nimport './b'\nrun()",
      "interface I {}\ntype T = number\ndeclare const d: number\ndeclare global {}\nimport './x'",
      "declare class C {}\ndeclare enum E { A }\nimport './x'",
      "namespace N { export interface I {} }\nimport './x'",
      "function f() {}\nexport function g() {}\nexport default function h() {}\nimport './x'",
      "'use strict'\n;\nimport './x'",
      "import type { T } from './t'\nimport { type U } from './u'\nexport type { V } from './v'\nconst a = 1",
      "setup()\nimport type { T } from './t'",
      "setup()\nimport x = require('./x')",
      "setup()\nexport import x = require('./x')",
      'setup()\nimport A = N.B',
    ]) {
      passes(check(source))
    }
  })

  test('an import counts only when the compilers keep it', () => {
    // Used only as a type: both drop it, so nothing is evaluated first.
    passes(check("setup()\nimport { T } from './t'\nlet x: T"))
    passes(check("setup()\nimport T from './t'\nlet x: T"))
    passes(check("setup()\nimport * as T from './t'\nlet x: T.U"))
    trips(check("setup()\nimport { T } from './t'\nlet x = T"), 'code-before-import')
    // import { type U } is dropped, or kept as a side-effect import where every import is kept.
    passes(check("setup()\nimport { type U } from './u'"))
    trips(check("setup()\nimport { type U } from './u'", VERBATIM), 'code-before-import')
    trips(check("setup()\nimport { type U } from './u'", PRESERVE), 'code-before-import')
    trips(check("setup()\nimport { T } from './t'\nlet x: T", VERBATIM), 'code-before-import')
    passes(check("setup()\nimport type { T } from './t'", VERBATIM))
  })

  test('the calls ts-jest hoists above the requires do not count', () => {
    for (const method of ['mock', 'unmock', 'enableAutomock', 'disableAutomock', 'deepUnmock']) {
      passes(check('jest.' + method + "('./a')\nimport './x'"))
      passes(
        check("import { jest as j } from '@jest/globals'\nj." + method + "('./a')\nimport './x'"),
      )
      passes(
        check("import * as G from '@jest/globals'\nG.jest." + method + "('./a')\nimport './x'"),
      )
    }
    passes(check("jest.unmock('./b').deepUnmock('./c')\nimport './x'"))
    trips(check("jest.doMock('./a')\nimport './x'"), 'code-before-import')
    trips(check("jest.fn()\nimport './x'"), 'code-before-import')
    trips(check("jest.mocked.mock('./a')\nimport './x'"), 'code-before-import')
    trips(
      check("import { jest as j } from '@jest/globals'\njest.mock('./a')\nimport './x'"),
      'code-before-import',
    )
  })
})

/** One test per source, named by it, so a failure says which case. */
function namedCases(
  guard: StandInGuard | null,
  cases: Readonly<Record<string, string>>,
  prefix = '',
): void {
  for (const [name, source] of Object.entries(cases)) {
    test(name, () => {
      if (guard === null) passes(check(prefix + source))
      else trips(check(prefix + source), guard)
    })
  }
}

function eachCase(guard: StandInGuard | null, sources: readonly string[]): void {
  for (const source of sources) {
    test(JSON.stringify(source), () => {
      if (guard === null) passes(check(source))
      else trips(check(source), guard)
    })
  }
}

describe('a function literal in a .each table', () => {
  const ROOTS = ['test', 'it', 'describe', 'xit', 'xtest', 'xdescribe', 'fit', 'fdescribe']

  describe('goes to ts-jest under any title, whatever the root', () => {
    eachCase('each-function-literal', [
      ...ROOTS.map((root) => root + ".each([[() => 1]])('%p', () => {})"),
      "test.concurrent.skip.each([[() => 1]])('%s', () => {})",
      "test.each([['a', () => 1]])('%d', () => {})",
      "it.each([[function () {}]])('%p', () => {})",
      "describe.each([{ f: () => 1 }])('$f', () => {})",
      "test.each([{ m() {} }])('$m', () => {})",
      "test.each([{ get g() { return 1 } }])('$g', () => {})",
      "test.each([[[class {}]]])('%s', () => {})",
      "describe.each`\n a\n ${() => 1}\n`('$a', () => {})",
      "import { it as t } from '@jest/globals'\nt.each([[() => 1]])('%p', () => {})",
      "import * as G from '@jest/globals'\nG.test.each([[() => 1]])('%p', () => {})",
      "test['each']([[() => 1]])('%p', () => {})",
      "test.each?.([[() => 1]])('%p', () => {})",
      "test?.each([[() => 1]])('%p', () => {})",
    ])
  })

  describe('held in a same-file variable, is read one hop', () => {
    eachCase(
      'each-function-literal',
      [
        'const cases = [[() => {}], [function () {}]]',
        'let cases = [[() => {}]]',
        'export const cases = [{ f: () => 1 }]',
      ].map((declaration) => declaration + "\ntest.each(cases)('case', () => {})"),
    )
    eachCase('each-function-literal', [
      "const cases = [[() => 1]]\ntest.each(cases as Row[])('%p', () => {})",
      "const cases = [[() => 1]]\ntest.each(cases satisfies Row[])('%p', () => {})",
    ])
  })

  describe('a table without a literal, a function only in the body, and other calls pass', () => {
    eachCase(null, [
      "test.each([[1, 2], ['a', { b: 3 }]])('%s', (a, b) => {})",
      "describe.each`\n a\n ${1}\n`('%s', () => { it('x', () => {}) })",
      // A function named in the table prints [Function f] through every title but %s, %o and %O.
      "const f = () => 1\ntest.each([[f]])('%p', (g) => { g(() => 2) })",
      "const f = () => 1\nconst cases = [[f]]\ntest.each(cases)('case', () => {})",
      "const cases = [[1]]\ntest.each(cases)('%s', () => {})",
      'items.each([() => 1])',
      "import { it as t } from 'other'\nt.each([[() => 1]])('%s', () => {})",
      // A table a call makes is not read by the literal rule, and its title prints nothing.
      "const rows = items.map((i) => [i.a])\ntest.each(rows)('$a', () => {})",
    ])
  })
})

describe('a function a .each table may hold by name', () => {
  const MAPPED = [
    "describe('x', () => {",
    '  const noop = () => {}',
    "  const values = [1, 'a', null, noop]",
    '  const rows = values.map((value) => [value])',
    "  test.each(rows)('prints %s', (value) => {})",
    '})',
  ].join('\n')

  describe('a title that can print the source over a table that is not provably function-free goes to ts-jest', () => {
    eachCase('each-function-reference', [
      MAPPED,
      "const f = () => 1\ntest.each([[f]])('%s', () => {})",
      "const f = () => 1\ntest.each([[f]])('%o', () => {})",
      "const f = () => 1\ntest.each([[f]])('%O', () => {})",
      "const f = () => 1\ntest.each([[1, f]])('a %p and %s', () => {})",
      "test.each(getRows())('%s', () => {})",
      "const rows = items.map((i) => [i.a])\ntest.each(rows)('%s', () => {})",
      'describe.each(rows)(title, () => {})',
      'describe.each(rows)(`${prefix} %s`, () => {})',
      "const t = test.each(rows)\nt('%s', () => {})",
      "const a = [1]\nconst a = [2]\ntest.each([[a]])('%s', () => {})",
      "class C {}\ntest.each([[C]])('%s', () => {})",
      'function f() {}\ntest.each([[f]])(`%s`, () => {})',
      "var cases = [[1]]\ntest.each(cases)('%s', () => {})",
      "test.each(cases)('%s', () => {})",
      "import cases from './cases'\ntest.each(cases)('%s', () => {})",
      "const cases = [[1]]\ndescribe('x', (cases: number[][]) => { test.each(cases)('%s', () => {}) })",
      "let cases = [[1]]\ncases = [[() => 1]]\ntest.each(cases)('%s', () => {})",
      "const a = [b]\nconst b = [a]\ntest.each([a])('%s', () => {})",
      "test.each([[o.f]])('%s', () => {})",
      "const undefined = () => 1\ntest.each([[undefined]])('%s', () => {})",
      "test.each([[Symbol]])('%s', () => {})",
      "test.each([{ [key]: 1 }])('%s', () => {})",
      "test.each([[...rows]])('%s', () => {})",
      "test.each([...rows])('%s', () => {})",
      "test.each([[`a${f}`]])('%s', () => {})",
      "test.each([[-f]])('%s', () => {})",
      "const NaN = () => 1\ntest.each([[-NaN]])('%s', () => {})",
    ])
  })

  describe('a name that is written or handed on is not provable', () => {
    eachCase('each-function-reference', [
      "const f = () => 1\nconst rows = []\nrows.push([f])\ntest.each(rows)('%s', () => {})",
      "const f = () => 1\nconst rows = [[1]]\nrows[0] = [f]\ntest.each(rows)('%s', () => {})",
      "const f = () => 1\nconst rows = [[1]]\nrows[0][0] = f\ntest.each(rows)('%s', () => {})",
      "const f = () => 1\nconst a = { f: 1 }\nconst rows = [a]\na.f = f\ntest.each(rows)('%s', () => {})",
      "const rows = [[1]]\nfill(rows)\ntest.each(rows)('%s', () => {})",
      "let rows = [[1]]\nrows! = [[() => 1]]\ntest.each(rows)('%s', () => {})",
      "let rows = [[1]]\n;(rows as any) = other\ntest.each(rows)('%s', () => {})",
      "let rows = [[1]]\nrows++\ntest.each(rows)('%s', () => {})",
      "const rows = [[1]]\nfor (rows of other) {}\ntest.each(rows)('%s', () => {})",
      "const rows = [[1]]\nconst same = rows\nsame.push([f])\ntest.each(same)('%s', () => {})",
    ])
  })

  describe('only the columns a %s, %o or %O prints must be function-free', () => {
    const FN = 'function helper() {}\n'
    const withFn = (sources: readonly string[]): string[] => sources.map((source) => FN + source)

    describe('a function named where nothing prints it passes', () => {
      eachCase(
        null,
        withFn([
          "test.each([['first', helper], ['second', helper]] as const)('runs %s', () => {})",
          "test.each([['first', { a: 1 }], ['second', helper]])('handles the shape (%s)', () => {})",
          "test.each([['a', helper]])('%s: %d', () => {})",
          "test.each([['a', helper]])('%s: %p', () => {})",
          "test.each([['a', 1, helper]])('%s %d', () => {})",
          "test.each([['a', helper]])('%# %s', () => {})",
          "test.each([['a', helper]])('%$ %s', () => {})",
          "test.each([['a', helper]])('%%s %s', () => {})",
          "const rows = [['a', helper]] as const\ntest.each(rows)('%s', () => {})",
          "test.each([['a', helper]])(`%s`, () => {})",
        ]),
      )
      namedCases(
        null,
        {
          'a single-value row, the object past the last placeholder':
            "test.each([{ cb: helper }])('%d %s', () => {})",
          'a string in a %o column': "test.each([['text', helper]])('%o %p', () => {})",
          'a string in a %O column': "test.each([['text', helper]])('%O %p', () => {})",
          'a function in a %j column': "test.each([[helper, 'a']])('%j %s', () => {})",
          'a function in a %p column': "test.each([[helper, 'a']])('%p %s', () => {})",
        },
        FN,
      )
    })

    describe('a function named in a column a %s, %o or %O prints goes to ts-jest', () => {
      eachCase(
        'each-function-reference',
        withFn([
          "test.each([[helper, 'a']])('%s', () => {})",
          "test.each([['a', helper]])('%d %s', () => {})",
          "test.each([['a', helper]])('%p %o', () => {})",
          "test.each([['a', helper]])('%s %O', () => {})",
          "test.each([['a', helper]])('%# %%s %s %s', () => {})",
          "test.each([[helper]])('%s', () => {})",
          "test.each([helper, 1])('%s', () => {})",
          "test.each([{ a: 1 }, helper])('%s', () => {})",
          "const row = ['a', helper]\ntest.each([row])('%d %s', () => {})",
          "test.each([['a', helper]])('%c %s', () => {})",
          "test.each([['a', helper]])('%# %# %d %s', () => {})",
          "test.each([['a', ...rest]])('%s', () => {})",
          "test.each([['a', helper]])(title, () => {})",
          "test.each([['a', helper]])(`%s ${suffix}`, () => {})",
          "test.each([['a', helper], rowB])('%s', () => {})",
          "test.each([['a', helper], [1]])('%d %s', () => {})",
        ]),
      )
    })

    describe('a value that can put a placeholder into the title sends the whole table back', () => {
      namedCases(
        'each-function-reference',
        {
          'an object holding %s fills %p, and the next value fills the new %s':
            "test.each([[{ a: '%s' }, helper]])('%p %d', () => {})",
          'a regex holding %s': "test.each([[/%s/, helper]])('%p %d', () => {})",
          'an array holding %s': "test.each([[['%s'], helper]])('%p %d', () => {})",
          'an object key holding %s': "test.each([[{ '%s': 1 }, helper]])('%p %d', () => {})",
          'a template holding %s': "test.each([[{ a: `%s` }, helper]])('%p %d', () => {})",
          'a name holding such an object':
            "const obj = { a: '%s' }\ntest.each([[obj, helper]])('%p %d', () => {})",
          'a title that prints nothing of its own':
            "test.each([[{ a: '%s' }, helper]])('%p %p', () => {})",
          'a value that cannot be read': "test.each([[make(), helper]])('%p %d', () => {})",
        },
        FN,
      )
      namedCases(
        null,
        {
          'an object holding no %': "test.each([[{ a: 'plain' }, helper]])('%p %d', () => {})",
          'a string holding %, which jest-each sets aside':
            "test.each([['100%s', helper]])('%p %d', () => {})",
          'a quiet title over a table nothing can be read from':
            "test.each(rows)('%p %p', () => {})",
        },
        FN,
      )
    })

    describe('a row with a hole fills the placeholders of the values before it', () => {
      namedCases(
        'each-function-reference',
        {
          'a value after a hole fills an earlier placeholder':
            "test.each([[1, , helper]])('%d %s', () => {})",
        },
        FN,
      )
    })
  })

  describe('a table only read by .each and other literals passes', () => {
    eachCase(null, [
      "const a = [1]\nconst b = { a }\nconst c = [...a, b]\ntest.each([[c]])('%s', () => {})",
      "const row = [1, 2]\nconst rows = [row, [...row]]\ntest.each(rows)('%s', () => {})",
      "const one = 1\nconst rows = [[one], [one]]\ntest.each(rows)('%s', () => {})",
      "const a = [1]\ntest.each([[a as number[]], [a!], [(a)]])('%s', () => {})",
      "const a = [1]\nconst rows = [[`${a}`]]\ntest.each(rows)('%s', () => {})",
    ])
  })

  describe('a table of provable literals passes under any title', () => {
    eachCase(null, [
      "describe('x', () => {\n  const cases = [['a', 1], [undefined, NaN], [{ k: -1 }], [[1, 2]]]\n  test.each(cases)('%s is %d', () => {})\n})",
      "test.each([[null, true, 1n, /x/g, `t`, +2, Infinity, { a: 'b', 'c': [1], [\"d\"]: 2 }]])('%s', () => {})",
      "test.each([[-Infinity], [-1n], [`a${1}`]])('%s', () => {})",
      "test.each([[-NaN], [+1], [-1.5]])('%o', () => {})",
      'const rows = [[1]] as const\ntest.each(rows)(title, () => {})',
      'test.each([[1]])(`%s`, () => {})',
      'test.each([])(title, () => {})',
    ])
  })

  describe('a title that prints no source passes, whatever the table', () => {
    eachCase(null, [
      "test.each(rows)('%p', () => {})",
      "test.each(rows)('$a', () => {})",
      "test.each(getRows())('%p %d %i %f %j %# %%', () => {})",
      "test.each(rows)('100%% %%s', () => {})",
      "test.each(rows)('a plain title', () => {})",
      'test.each(rows)(`a plain title`, () => {})',
      "const f = () => 1\ntest.each([[f]])('a plain title', () => {})",
    ])
  })

  describe('a tagged template naming a function passes: its titles pretty-format', () => {
    eachCase(null, [
      "const f = () => 1\ntest.each`\n a\n ${f}\n`('$a', () => {})",
      "test.each`\n a\n ${getRow()}\n`('%s $a', () => {})",
    ])
  })

  describe('a read of .each that is not a call goes to ts-jest, whatever the title', () => {
    eachCase('each-function-reference', [
      "const f = () => 1\ntest['each']([[f]])('%s', () => {})",
      "const f = () => 1\ntest.each?.([[f]])('%s', () => {})",
      "const f = () => 1\ntest?.each([[f]])('%s', () => {})",
      "const each = test.each\neach([[1]])('%p', () => {})",
      "(test.each as any)([[1]])('%p', () => {})",
      'register(describe.each)',
      "const pick = { each: it['each'] }",
    ])
    eachCase(null, [
      "const each = items.each\neach([[1]])('%s', () => {})",
      "other.each([[f]])('%s', () => {})",
    ])
  })

  test('a chain of names that each hold the one before twice resolves in linear time', () => {
    const chain = ['const a0 = [1]']
    for (let level = 1; level <= 40; level++) {
      chain.push('const a' + level + ' = [a' + (level - 1) + ', a' + (level - 1) + ']')
    }
    chain.push("test.each(a40)('%s', () => {})")
    passes(check(chain.join('\n')))
  })
})
