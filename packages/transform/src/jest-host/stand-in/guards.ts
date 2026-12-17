// Guards for one file of a stand-in rule: syntax Oxc can't reproduce the way ts-jest's whole
// TypeScript program does. A tripped guard sends only that file to ts-jest. The sections are the
// namespace, ambient const enum, declaration-only import, decorator metadata, code-before-import
// and `.each` function literal guards. Pure over a parsed program and a probe for the two things a
// single file can't tell (what a relative import's name is, and whether a relative module has only
// a declaration file).
import type {
  Class,
  Function as FunctionNode,
  ImportDeclaration,
  Node,
  ParamPattern,
  Program,
  Statement,
  TSType,
} from 'oxc-parser'
import { walk } from 'oxc-walker'
import type { EmitOptions } from '../../internal/tsconfig.ts'
import { type ImportBinding, isImportReference, walkProgram } from '../../runner/analyse.ts'

/** What a project import's name declares in the module it comes from. */
export type ImportedDeclaration =
  | 'class'
  | 'interface'
  | 'enum'
  | 'const-enum'
  | 'alias'
  | 'unknown'

/** The reads a guard can't make from one file; the host wires them to the import graph. */
export interface GuardProbe {
  /** What `name` is in the module `specifier` (a project file) names; `unknown` when it can't be read. */
  classify(specifier: string, name: string): ImportedDeclaration
  /**
   * Whether `specifier` is a file of the project: a relative one, or a bare one a tsconfig `paths`
   * pattern (or `baseUrl`) names. Any other bare specifier is a package.
   */
  project(specifier: string): boolean
  /** Whether the relative `specifier` resolves only to a declaration file (`.d.ts`). */
  declarationOnly(specifier: string): boolean
}

/** Which guard tripped. */
export type StandInGuard =
  | 'standard-decorators'
  | 'accessor'
  | 'export-equals'
  | 'namespace'
  | 'declare-const-enum'
  | 'const-enum-import'
  | 'decorator-order'
  | 'declaration-only-import'
  | 'metadata'
  | 'code-before-import'
  | 'each-function-literal'

export type GuardResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly guard: StandInGuard; readonly reason: string }

const PASS: GuardResult = { ok: true }

function trip(guard: StandInGuard, reason: string): GuardResult {
  return { ok: false, guard, reason }
}

function hasDecorators(node: Node): boolean {
  return 'decorators' in node && Array.isArray(node.decorators) && node.decorators.length > 0
}

/** The declaration an export wraps, else the statement itself. */
function declarationOf(statement: Statement): Statement | null {
  if (statement.type === 'ExportNamedDeclaration') return statement.declaration
  if (statement.type === 'ExportDefaultDeclaration') return null
  return statement
}

function isRelative(specifier: string): boolean {
  return specifier.startsWith('.')
}

/** What `@jest/globals` binds in a file. */
interface JestGlobals {
  /** Each named import: its local name to the name it is imported by. */
  readonly locals: ReadonlyMap<string, string>
  /** The local names of namespace imports. */
  readonly namespaces: ReadonlySet<string>
}

function jestGlobalsOf(program: Program): JestGlobals {
  const locals = new Map<string, string>()
  const namespaces = new Set<string>()
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.source.value !== '@jest/globals') {
      continue
    }
    for (const specifier of statement.specifiers) {
      if (specifier.type === 'ImportNamespaceSpecifier') namespaces.add(specifier.local.name)
      else if (specifier.type === 'ImportSpecifier') {
        const { imported } = specifier
        locals.set(
          specifier.local.name,
          imported.type === 'Identifier' ? imported.name : imported.value,
        )
      }
    }
  }
  return { locals, namespaces }
}

// --- namespaces ---

function namespaceName(id: Node): string | null {
  if (id.type === 'Identifier') return id.name
  if (id.type === 'TSQualifiedName') return namespaceName(id.left)
  return null
}

/** The body of a namespace that is not ambient and holds something at run time, else `null`. */
function valueNamespaceBody(declaration: Statement | null): readonly Statement[] | null {
  if (declaration?.type !== 'TSModuleDeclaration' || declaration.declare) return null
  const body = declaration.body
  return body?.type === 'TSModuleBlock' && isInstantiated(body.body) ? body.body : null
}

/** Whether a namespace body holds anything that exists at run time. */
function isInstantiated(statements: readonly Statement[]): boolean {
  return statements.some((statement) => {
    const declaration = declarationOf(statement)
    if (declaration === null) return true
    switch (declaration.type) {
      case 'TSInterfaceDeclaration':
      case 'TSTypeAliasDeclaration':
        return false
      case 'ImportDeclaration':
        return false
      case 'TSModuleDeclaration':
        return valueNamespaceBody(declaration) !== null
      case 'VariableDeclaration':
      case 'ClassDeclaration':
      case 'FunctionDeclaration':
      case 'TSEnumDeclaration':
        return declaration.declare !== true
      default:
        return true
    }
  })
}

/** Reads one statement list for namespace merging and non-const exports. */
function namespaceProblem(statements: readonly Statement[], inNamespace: boolean): string | null {
  const seen = new Set<string>()
  for (const statement of statements) {
    if (inNamespace && statement.type === 'ExportNamedDeclaration') {
      const declaration = statement.declaration
      if (
        declaration?.type === 'VariableDeclaration' &&
        declaration.kind !== 'const' &&
        !declaration.declare
      ) {
        return 'a namespace exports a variable that is not const, which Oxc does not support'
      }
    }
    const declaration = declarationOf(statement)
    const body = valueNamespaceBody(declaration)
    if (declaration?.type !== 'TSModuleDeclaration' || body === null) continue
    const name = namespaceName(declaration.id)
    if (name === null) continue
    if (seen.has(name)) {
      return `the namespace ${name} is declared twice and Oxc gives each its own scope`
    }
    seen.add(name)
    const inner = namespaceProblem(body, true)
    if (inner !== null) return inner
  }
  return null
}

function isModuleFile(statements: readonly Statement[]): boolean {
  return statements.some(
    (statement) =>
      statement.type === 'ImportDeclaration' ||
      statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration' ||
      statement.type === 'ExportAllDeclaration' ||
      statement.type === 'TSExportAssignment' ||
      (statement.type === 'TSImportEqualsDeclaration' &&
        statement.moduleReference.type === 'TSExternalModuleReference'),
  )
}

function namespaceGuard(program: Program): GuardResult {
  const statements = program.body
  if (!isModuleFile(statements)) {
    if (statements.some((statement) => valueNamespaceBody(declarationOf(statement)) !== null)) {
      return trip(
        'namespace',
        'a namespace in a script file merges with other files, which a per-file transform cannot see',
      )
    }
  }
  const problem = namespaceProblem(statements, false)
  return problem === null ? PASS : trip('namespace', problem)
}

// --- value use of names ---

/** The first of `names` the program refers to in a value position (types and `declare` skipped). */
function firstValueUse(program: Program, names: ReadonlySet<string>): string | undefined {
  return valueUses(program, names)[0]
}

/** Every name of `names` the program refers to in a value position, in source order. */
function valueUses(program: Program, names: ReadonlySet<string>): string[] {
  if (names.size === 0) return []
  const bindings = new Map<string, ImportBinding>()
  for (const name of names) bindings.set(name, { index: 0, imported: null })
  return walkProgram(program, bindings, { typescript: true })
    .references.filter(isImportReference)
    .map((reference) => reference.name)
}

// --- ambient and imported const enums ---

/** The ambient const enums of a file: names read in the file, and names a module declares. */
interface AmbientEnums {
  /** A global enum's name, or the leftmost namespace an ambient enum sits in (`N` of `N.E.A`). */
  readonly names: Set<string>
  /** `declare module 'x'`: the enums it declares, by module specifier. */
  readonly modules: Map<string, Set<string>>
}

function addAmbientEnums(
  statements: readonly Statement[],
  ambient: boolean,
  scope: { readonly leftmost: string | null; readonly module: string | null },
  out: AmbientEnums,
): void {
  for (const statement of statements) {
    const declaration = declarationOf(statement)
    if (declaration?.type === 'TSEnumDeclaration') {
      if (!declaration.const || !(ambient || declaration.declare)) continue
      if (scope.module !== null) {
        const known = out.modules.get(scope.module) ?? new Set<string>()
        known.add(declaration.id.name)
        out.modules.set(scope.module, known)
      } else out.names.add(scope.leftmost ?? declaration.id.name)
    } else if (declaration?.type === 'TSModuleDeclaration') {
      const body = declaration.body
      if (body?.type !== 'TSModuleBlock') continue
      const inside = ambient || declaration.declare
      if (declaration.id.type === 'Literal') {
        addAmbientEnums(
          body.body,
          inside,
          { leftmost: null, module: String(declaration.id.value) },
          out,
        )
      } else if (declaration.kind === 'global') {
        addAmbientEnums(body.body, inside, { leftmost: null, module: null }, out)
      } else {
        const own = namespaceName(declaration.id)
        addAmbientEnums(
          body.body,
          inside,
          { leftmost: scope.leftmost ?? own, module: scope.module },
          out,
        )
      }
    }
  }
}

function ambientConstEnums(statements: readonly Statement[]): AmbientEnums {
  const out: AmbientEnums = { names: new Set(), modules: new Map() }
  addAmbientEnums(statements, false, { leftmost: null, module: null }, out)
  return out
}

/**
 * A relative or project import of a name that is a `const enum` there, read as a value: tsc inlines
 * it, but ts-jest may compile the exporting file itself (its emit erases the enum), so Oxc's import
 * would read `undefined`. `preserveConstEnums` and `isolatedModules` keep the enum object, so
 * neither trips.
 */
function constEnumImportGuard(
  program: Program,
  emit: EmitOptions,
  probe: GuardProbe,
  ambient: AmbientEnums,
): GuardResult {
  if (emit.preserveConstEnums === true || emit.isolatedModules === true) return PASS
  const named = new Map<string, { specifier: string; imported: string }>()
  const namespaces = new Map<string, string>()
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue
    const specifier = statement.source.value
    const known = ambient.modules.has(specifier)
    if (!known && !isRelative(specifier) && !probe.project(specifier)) continue
    for (const item of statement.specifiers) {
      if (item.type === 'ImportSpecifier') {
        if (item.importKind === 'type') continue
        const imported =
          item.imported.type === 'Identifier' ? item.imported.name : item.imported.value
        named.set(item.local.name, { specifier, imported })
      } else if (item.type === 'ImportDefaultSpecifier') {
        named.set(item.local.name, { specifier, imported: 'default' })
      } else namespaces.set(item.local.name, specifier)
    }
  }
  const isEnum = (specifier: string, name: string): boolean =>
    ambient.modules.get(specifier)?.has(name) === true ||
    (!ambient.modules.has(specifier) && probe.classify(specifier, name) === 'const-enum')
  const enums = new Set<string>()
  for (const [local, target] of named) {
    if (isEnum(target.specifier, target.imported)) enums.add(local)
  }
  const used = firstValueUse(program, enums)
  const target = used === undefined ? undefined : named.get(used)
  if (used !== undefined && target !== undefined) {
    return trip(
      'const-enum-import',
      `${used} is a const enum of ${target.specifier}, which TypeScript inlines and Oxc imports`,
    )
  }
  if (namespaces.size === 0) return PASS
  let result: GuardResult = PASS
  walk(program, {
    enter(node) {
      if (!result.ok || node.type !== 'MemberExpression') return
      const { object, property } = node
      if (object.type !== 'Identifier' || node.computed) return
      const specifier = namespaces.get(object.name)
      if (specifier === undefined || property.type !== 'Identifier') return
      if (isEnum(specifier, property.name)) {
        result = trip(
          'const-enum-import',
          `${object.name}.${property.name} is a const enum of ${specifier}, which TypeScript inlines and Oxc imports`,
        )
      }
    },
  })
  return result
}

// --- decorator order ---

/** A decorated static member before a decorated instance one: tsc applies the instance ones first. */
function decoratorOrderGuard(program: Program): GuardResult {
  let result: GuardResult = PASS
  walk(program, {
    enter(node) {
      if (!result.ok || (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression')) {
        return
      }
      let staticDecorated = false
      for (const member of node.body.body) {
        if (member.type !== 'MethodDefinition' && member.type !== 'PropertyDefinition') continue
        if (member.type === 'MethodDefinition' && member.kind === 'constructor') continue
        const decorated =
          hasDecorators(member) ||
          (member.type === 'MethodDefinition' && member.value.params.some(paramDecorated))
        if (!decorated) continue
        if (member.static) staticDecorated = true
        else if (staticDecorated) {
          result = trip(
            'decorator-order',
            'a decorated static member comes before a decorated instance member: tsc applies the instance ones first, Oxc in source order',
          )
          return
        }
      }
    },
  })
  return result
}

// --- declaration-only imports ---

function declarationOnlyGuard(program: Program, probe: GuardProbe): GuardResult {
  // The probe memoises each specifier's answer.
  const only = (specifier: string): boolean =>
    (isRelative(specifier) || probe.project(specifier)) && probe.declarationOnly(specifier)
  const locals = new Map<string, string>()
  for (const statement of program.body) {
    if (statement.type === 'ExportAllDeclaration' && statement.exportKind !== 'type') {
      if (only(statement.source.value)) {
        return trip(
          'declaration-only-import',
          `export * from ${statement.source.value}, which has only a declaration file`,
        )
      }
    } else if (
      statement.type === 'ExportNamedDeclaration' &&
      statement.source !== null &&
      statement.exportKind !== 'type'
    ) {
      const live = statement.specifiers.some((specifier) => specifier.exportKind !== 'type')
      if (live && only(statement.source.value)) {
        return trip(
          'declaration-only-import',
          `a re-export from ${statement.source.value}, which has only a declaration file`,
        )
      }
    } else if (statement.type === 'ImportDeclaration' && statement.importKind !== 'type') {
      if (!only(statement.source.value)) continue
      for (const specifier of statement.specifiers) {
        if (specifier.type === 'ImportSpecifier' && specifier.importKind === 'type') continue
        locals.set(specifier.local.name, statement.source.value)
      }
    }
  }
  const used = firstValueUse(program, new Set(locals.keys()))
  if (used === undefined) return PASS
  return trip(
    'declaration-only-import',
    `${used} is used as a value but ${locals.get(used)} has only a declaration file`,
  )
}

// --- decorator metadata ---

/** An imported name: where it came from, and what it was called there (`null` for a namespace). */
interface ImportedName {
  readonly specifier: string
  readonly imported: string | null
  readonly typeOnly: boolean
}

/** What a namespace declares: each member's kind, and its own members when it is a namespace. */
type Members = Map<string, { kind: ImportedDeclaration | null; members: Members | null }>

interface FileNames {
  readonly imports: ReadonlyMap<string, ImportedName>
  /** What each type-or-class name declared in the file is. */
  readonly locals: ReadonlyMap<string, ImportedDeclaration>
  /** The file's namespaces, merged by name. */
  readonly namespaces: Members
  /** Every type parameter name the file declares. */
  readonly typeParameters: ReadonlySet<string>
}

/** What a name declares, merged: an enum or alias decides, a value beside an interface is unknown. */
export interface DeclarationNotes {
  readonly kinds: Map<string, ImportedDeclaration>
  /** Names declared as a variable or function: a value that is not a class. */
  readonly values: Set<string>
}

export function newDeclarationNotes(): DeclarationNotes {
  return { kinds: new Map(), values: new Set() }
}

/** Notes what `node` declares, when it declares a class, interface, enum, alias, variable or function. */
export function noteDeclaration(notes: DeclarationNotes, node: Node): void {
  const note = (name: string, kind: ImportedDeclaration): void => {
    const known = notes.kinds.get(name)
    // An enum or alias can't merge into a class or interface, so it decides; a class beside an
    // interface of its name is the class.
    if (
      known === undefined ||
      kind === 'enum' ||
      kind === 'const-enum' ||
      kind === 'alias' ||
      (kind === 'class' && known === 'interface')
    ) {
      notes.kinds.set(name, kind)
    }
  }
  switch (node.type) {
    case 'ClassDeclaration':
      if (node.id !== null) note(node.id.name, 'class')
      break
    case 'TSInterfaceDeclaration':
      note(node.id.name, 'interface')
      break
    case 'TSEnumDeclaration':
      note(node.id.name, node.const ? 'const-enum' : 'enum')
      break
    case 'TSTypeAliasDeclaration':
      note(node.id.name, 'alias')
      break
    case 'FunctionDeclaration':
      if (node.id !== null) notes.values.add(node.id.name)
      break
    case 'VariableDeclaration':
      for (const declarator of node.declarations) {
        if (declarator.id.type === 'Identifier') notes.values.add(declarator.id.name)
      }
      break
    default:
  }
}

/** The kinds the notes settled on: an interface that shares its name with a variable or function is unknown. */
export function settledKinds(notes: DeclarationNotes): Map<string, ImportedDeclaration> {
  const kinds = new Map(notes.kinds)
  for (const [name, kind] of kinds) {
    if (kind === 'interface' && notes.values.has(name)) kinds.set(name, 'unknown')
  }
  return kinds
}

function membersOf(statements: readonly Statement[], into: Members): void {
  const notes = newDeclarationNotes()
  for (const statement of statements) {
    const declaration = declarationOf(statement)
    if (declaration === null) continue
    noteDeclaration(notes, declaration)
    if (declaration.type === 'TSModuleDeclaration' && declaration.body?.type === 'TSModuleBlock') {
      namespaceInto(declaration, into)
    }
  }
  for (const [name, kind] of settledKinds(notes)) {
    const known = into.get(name)
    into.set(name, { kind, members: known?.members ?? null })
  }
}

/** Adds a namespace declaration (`namespace A.B {}` is A holding B) to `into`, merging by name. */
function namespaceInto(declaration: Node, into: Members): void {
  if (declaration.type !== 'TSModuleDeclaration' || declaration.id.type === 'Literal') return
  if (declaration.body?.type !== 'TSModuleBlock') return
  const path: string[] = []
  const read = (id: Node): void => {
    if (id.type === 'TSQualifiedName') {
      read(id.left)
      path.push(id.right.name)
    } else if (id.type === 'Identifier') path.push(id.name)
  }
  read(declaration.id)
  let level = into
  for (const part of path) {
    let entry = level.get(part)
    if (entry === undefined) {
      entry = { kind: null, members: new Map() }
      level.set(part, entry)
    } else if (entry.members === null) {
      entry = { kind: entry.kind, members: new Map() }
      level.set(part, entry)
    }
    level = entry.members ?? new Map()
  }
  membersOf(declaration.body.body, level)
}

function collectNames(program: Program): FileNames {
  const imports = new Map<string, ImportedName>()
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration') continue
    const specifier = statement.source.value
    for (const item of statement.specifiers) {
      const typeOnly =
        statement.importKind === 'type' ||
        (item.type === 'ImportSpecifier' && item.importKind === 'type')
      if (item.type === 'ImportSpecifier') {
        const imported =
          item.imported.type === 'Identifier' ? item.imported.name : item.imported.value
        imports.set(item.local.name, { specifier, imported, typeOnly })
      } else if (item.type === 'ImportDefaultSpecifier') {
        imports.set(item.local.name, { specifier, imported: 'default', typeOnly })
      } else {
        imports.set(item.local.name, { specifier, imported: null, typeOnly })
      }
    }
  }
  const notes = newDeclarationNotes()
  const namespaces: Members = new Map()
  const typeParameters = new Set<string>()
  walk(program, {
    enter(node) {
      noteDeclaration(notes, node)
      if (node.type === 'TSTypeParameter') typeParameters.add(node.name.name)
    },
  })
  for (const statement of program.body) {
    const declaration = declarationOf(statement)
    if (declaration?.type === 'TSModuleDeclaration') namespaceInto(declaration, namespaces)
  }
  return { imports, locals: settledKinds(notes), namespaces, typeParameters }
}

/** The names of a type reference, left to right, or `null` for a form with no plain name. */
function namePath(name: Node): string[] | null {
  if (name.type === 'Identifier') return [name.name]
  if (name.type === 'TSQualifiedName') {
    const left = namePath(name.left)
    return left === null ? null : [...left, name.right.name]
  }
  return null
}

// The global constructors (and the aliases of them) whose metadata TypeScript and Oxc both read as
// the same name, or as `Object`, whatever else the program declares.
const NATIVE_TYPES: ReadonlySet<string> = new Set([
  'String',
  'Number',
  'Boolean',
  'Object',
  'Array',
  'ReadonlyArray',
  'Promise',
  'Date',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'Function',
  'Symbol',
  'BigInt',
  'Error',
  'RegExp',
  'ArrayBuffer',
  'DataView',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'Record',
  'Partial',
  'Required',
  'Readonly',
  'Pick',
  'Omit',
])

/** Why Oxc's metadata for `type` may differ from TypeScript's, or `null` when it can't. */
function metadataProblem(type: TSType, names: FileNames, probe: GuardProbe): string | null {
  switch (type.type) {
    case 'TSParenthesizedType':
      return metadataProblem(type.typeAnnotation, names, probe)
    case 'TSUnionType':
    case 'TSIntersectionType': {
      return type.types.some(containsReference)
        ? 'a union or intersection holds a type reference, which TypeScript serializes by what it resolves to'
        : null
    }
    case 'TSTypeReference': {
      const parts = namePath(type.typeName)
      const first = parts?.[0]
      if (parts === null || first === undefined) return null
      const imported = names.imports.get(first)
      if (imported !== undefined) {
        const project = isRelative(imported.specifier) || probe.project(imported.specifier)
        if (!project) return null
        const name = parts.length === 1 ? imported.imported : (parts.at(-1) ?? null)
        if (name === null) return null
        return importedProblem(
          first,
          probe.classify(imported.specifier, name),
          imported.specifier,
          imported.typeOnly,
        )
      }
      if (parts.length > 1) return qualifiedProblem(parts, names)
      const local = names.locals.get(first)
      if (local !== undefined) {
        return local === 'class' || local === 'interface'
          ? null
          : `${first} is ${describeKind(local)}, which Oxc serializes as Object`
      }
      if (names.typeParameters.has(first) || NATIVE_TYPES.has(first)) return null
      return `${first} is neither declared in the file nor imported, so what it names is not known`
    }
    default:
      return null
  }
}

/** `Ns.Color`: read through the file's own namespaces, else a problem. */
function qualifiedProblem(parts: readonly string[], names: FileNames): string | null {
  let level: Members | null = names.namespaces
  let found: { kind: ImportedDeclaration | null; members: Members | null } | undefined
  for (const part of parts) {
    found = level?.get(part)
    if (found === undefined) {
      return `${parts.join('.')} is not a namespace member declared in the file`
    }
    level = found.members
  }
  const kind = found?.kind ?? null
  return kind === 'class' || kind === 'interface'
    ? null
    : `${parts.join('.')} is ${kind === null ? 'not a class or interface' : describeKind(kind)}`
}

function describeKind(kind: ImportedDeclaration): string {
  switch (kind) {
    case 'enum':
    case 'const-enum':
      return 'an enum'
    case 'alias':
      return 'a type alias'
    case 'unknown':
      return 'not known'
    default:
      return `a ${kind}`
  }
}

function unwrap(type: TSType): TSType {
  return type.type === 'TSParenthesizedType' ? unwrap(type.typeAnnotation) : type
}

function containsReference(type: TSType): boolean {
  const inner = unwrap(type)
  if (inner.type === 'TSTypeReference') return true
  if (inner.type === 'TSUnionType' || inner.type === 'TSIntersectionType') {
    return inner.types.some(containsReference)
  }
  return false
}

function importedProblem(
  local: string,
  kind: ImportedDeclaration,
  specifier: string,
  typeOnly: boolean,
): string | null {
  // A value import of a class carries the class; a type-only import of one is `Function` in tsc.
  if (kind === 'interface' || (kind === 'class' && !typeOnly)) return null
  const what = kind === 'unknown' ? 'cannot be read' : `is ${describeKind(kind)}`
  return `${local} from ${specifier} ${what}${typeOnly ? ' (a type-only import)' : ''}, so its decorator metadata cannot be known`
}

function annotationOf(param: ParamPattern): TSType | null {
  switch (param.type) {
    case 'TSParameterProperty':
      return annotationOf(param.parameter)
    case 'AssignmentPattern':
      return annotationOf(param.left)
    case 'Identifier':
    case 'ObjectPattern':
    case 'ArrayPattern':
    case 'RestElement':
      return param.typeAnnotation?.typeAnnotation ?? null
    default:
      return null
  }
}

function paramDecorated(param: ParamPattern): boolean {
  if (hasDecorators(param)) return true
  return param.type === 'TSParameterProperty' && paramDecorated(param.parameter)
}

function paramTypes(fn: FunctionNode): TSType[] {
  const types: TSType[] = []
  for (const param of fn.params) {
    const type = annotationOf(param)
    if (type !== null) types.push(type)
  }
  return types
}

/** The types a decorated class's metadata is made from. */
function metadataTypes(cls: Class): TSType[] {
  const types: TSType[] = []
  const classDecorated =
    hasDecorators(cls) ||
    cls.body.body.some(
      (member) =>
        member.type === 'MethodDefinition' &&
        member.kind === 'constructor' &&
        member.value.params.some(paramDecorated),
    )
  for (const member of cls.body.body) {
    if (member.type === 'MethodDefinition') {
      if (member.kind === 'constructor') {
        if (classDecorated) types.push(...paramTypes(member.value))
        continue
      }
      if (hasDecorators(member) || member.value.params.some(paramDecorated)) {
        types.push(...paramTypes(member.value))
        const returned = member.value.returnType?.typeAnnotation
        if (returned !== undefined) types.push(returned)
      }
    } else if (member.type === 'PropertyDefinition' && hasDecorators(member)) {
      const annotation = member.typeAnnotation?.typeAnnotation
      if (annotation !== undefined) types.push(annotation)
    }
  }
  return types
}

function metadataGuard(program: Program, probe: GuardProbe): GuardResult {
  const names = collectNames(program)
  let result: GuardResult = PASS
  walk(program, {
    enter(node) {
      if (!result.ok || (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression'))
        return
      for (const type of metadataTypes(node)) {
        const problem = metadataProblem(type, names, probe)
        if (problem !== null) {
          result = trip('metadata', problem)
          return
        }
      }
    },
  })
  return result
}

// --- code before an import ---

// ts-jest 29.4.15 `dist/transformers/hoist-jest.js` L13: the calls its hoister moves above the
// requires (the stand-in's hoister moves the same ones).
const TS_JEST_HOISTED_CALLS: ReadonlySet<string> = new Set([
  'mock',
  'unmock',
  'enableAutomock',
  'disableAutomock',
  'deepUnmock',
])

/** ts-jest's `shouldHoistExpression` (hoist-jest.js L26-L44), over an Oxc expression. */
function hoistedByTsJest(node: Node, globals: JestGlobals): boolean {
  const importsJest =
    globals.namespaces.size > 0 || [...globals.locals.values()].some((name) => name === 'jest')
  const isRoot = (name: string): boolean =>
    globals.namespaces.has(name) || globals.locals.get(name) === 'jest'
  const hoisted = (current: Node): boolean => {
    if (current.type !== 'CallExpression') return false
    const callee = current.callee
    if (callee.type !== 'MemberExpression' || callee.computed) return false
    if (callee.property.type !== 'Identifier' || !TS_JEST_HOISTED_CALLS.has(callee.property.name)) {
      return false
    }
    const object = callee.object
    // ts-jest hoists `jest.mock()` and, for an import, `ns.jest.mock()`; a global `jest.x.mock()` stays.
    if (importsJest) {
      if (object.type === 'Identifier' && isRoot(object.name)) return true
      if (
        object.type === 'MemberExpression' &&
        object.object.type === 'Identifier' &&
        isRoot(object.object.name)
      ) {
        return true
      }
    } else if (object.type === 'Identifier' && object.name === 'jest') {
      return true
    }
    return hoisted(object)
  }
  return hoisted(node)
}

/**
 * What a top-level statement does to the order of a CommonJS emit against an ES module one:
 * `loads` a module (Oxc evaluates the `import` before the file's own code), `runs` code where it
 * stands (both compilers keep it in place, `import x = require()` included), or `inert`.
 */
type RuntimeRole = 'loads' | 'runs' | 'inert'

function runtimeRole(
  statement: Statement,
  globals: JestGlobals,
  loadsImport: (declaration: ImportDeclaration) => boolean,
): RuntimeRole {
  switch (statement.type) {
    case 'ImportDeclaration':
      return loadsImport(statement) ? 'loads' : 'inert'
    case 'ExportAllDeclaration':
      return statement.exportKind !== 'type' ? 'loads' : 'inert'
    case 'ExportNamedDeclaration':
      if (statement.source !== null) {
        return statement.exportKind !== 'type' &&
          (statement.specifiers.length === 0 ||
            statement.specifiers.some((specifier) => specifier.exportKind !== 'type'))
          ? 'loads'
          : 'inert'
      }
      return statement.declaration === null
        ? 'inert'
        : runtimeRole(statement.declaration, globals, loadsImport)
    case 'ExpressionStatement':
      return statement.directive !== null || hoistedByTsJest(statement.expression, globals)
        ? 'inert'
        : 'runs'
    case 'EmptyStatement':
    case 'FunctionDeclaration':
    case 'TSDeclareFunction':
    case 'TSInterfaceDeclaration':
    case 'TSTypeAliasDeclaration':
    case 'TSNamespaceExportDeclaration':
      return 'inert'
    case 'ExportDefaultDeclaration':
      return statement.declaration.type === 'FunctionDeclaration' ||
        statement.declaration.type === 'TSInterfaceDeclaration' ||
        statement.declaration.type === 'TSDeclareFunction'
        ? 'inert'
        : 'runs'
    case 'TSModuleDeclaration':
      return valueNamespaceBody(statement) !== null ? 'runs' : 'inert'
    case 'ClassDeclaration':
    case 'VariableDeclaration':
    case 'TSEnumDeclaration':
      return statement.declare === true ? 'inert' : 'runs'
    case 'TSImportEqualsDeclaration':
      // Oxc and ts-jest both emit `const x = require()` / `var A = N.B` where it stands.
      return statement.importKind === 'type' ? 'inert' : 'runs'
    default:
      return 'runs'
  }
}

function codeBeforeImportGuard(
  program: Program,
  emit: EmitOptions,
  globals: JestGlobals,
): GuardResult {
  const keepsEveryImport = emit.verbatimModuleSyntax === true || emit.preserveValueImports === true
  let used: ReadonlySet<string> | undefined
  // Both compilers drop an import none of whose bindings has a value use, unless every import is kept.
  const loadsImport = (declaration: ImportDeclaration): boolean => {
    if (declaration.importKind === 'type') return false
    if (declaration.specifiers.length === 0 || keepsEveryImport) return true
    if (used === undefined) {
      const locals = new Set<string>()
      for (const statement of program.body) {
        if (statement.type !== 'ImportDeclaration') continue
        for (const specifier of statement.specifiers) locals.add(specifier.local.name)
      }
      used = new Set(valueUses(program, locals))
    }
    const valueUsed = used
    return declaration.specifiers.some(
      (specifier) =>
        !(specifier.type === 'ImportSpecifier' && specifier.importKind === 'type') &&
        valueUsed.has(specifier.local.name),
    )
  }
  const roleOf = (statement: Statement): RuntimeRole => runtimeRole(statement, globals, loadsImport)
  // The cheap test first: with nothing that runs, no import needs its uses read.
  const firstRun = program.body.findIndex(
    (statement) => statement.type !== 'ImportDeclaration' && roleOf(statement) === 'runs',
  )
  if (firstRun < 0) return PASS
  const last = program.body.findLastIndex((statement) => roleOf(statement) === 'loads')
  return last > firstRun
    ? trip(
        'code-before-import',
        'code runs before an import, which ts-jest emits as a require below it and Oxc evaluates first',
      )
    : PASS
}

// --- function literals in a `.each` table ---

const TEST_API_NAMES: ReadonlySet<string> = new Set([
  'test',
  'it',
  'describe',
  'xit',
  'xtest',
  'xdescribe',
  'fit',
  'fdescribe',
])

/**
 * One `.each` call or tagged template: what it is called on, and the nodes that hold its table.
 * `call` is false for a tagged template, whose titles are `$name` ones. For a call, `title` is the
 * first argument of the call that takes the title, `undefined` when that call can't be found.
 */
interface EachSite {
  readonly root: Node
  readonly tables: readonly Node[]
  readonly call: boolean
  readonly title: Node | undefined
}

/** The object a non-computed `.each` member is read from, else `null`. */
function eachObject(callee: Node): Node | null {
  return callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'each'
    ? callee.object
    : null
}

function eachRootedAtTestApi(node: Node, globals: JestGlobals): boolean {
  if (node.type === 'Identifier') {
    const imported = globals.locals.get(node.name)
    return TEST_API_NAMES.has(node.name) || (imported !== undefined && TEST_API_NAMES.has(imported))
  }
  if (node.type !== 'MemberExpression' || node.computed) return false
  if (
    node.object.type === 'Identifier' &&
    globals.namespaces.has(node.object.name) &&
    node.property.type === 'Identifier' &&
    TEST_API_NAMES.has(node.property.name)
  ) {
    return true
  }
  return eachRootedAtTestApi(node.object, globals)
}

/** What a file declares under one name: how many times it is bound or written, and the first initializer. */
interface Binding {
  count: number
  /** The initializer of the first binding when it is a `const` or `let` declarator of the name, else `null`. */
  init: Node | null
}

/** Every name the file binds or assigns, in any scope. */
type Bindings = ReadonlyMap<string, Binding>

/** The names a binding or assignment pattern introduces. */
function patternNames(pattern: Node | null, out: string[]): void {
  if (pattern === null) return
  switch (pattern.type) {
    case 'Identifier':
      out.push(pattern.name)
      break
    case 'ObjectPattern':
      for (const property of pattern.properties) {
        patternNames(property.type === 'RestElement' ? property.argument : property.value, out)
      }
      break
    case 'ArrayPattern':
      for (const element of pattern.elements) patternNames(element, out)
      break
    case 'AssignmentPattern':
      patternNames(pattern.left, out)
      break
    case 'RestElement':
      patternNames(pattern.argument, out)
      break
    case 'TSParameterProperty':
      patternNames(pattern.parameter, out)
      break
    default:
  }
}

/**
 * The index a `.each` table is resolved through: every binding of every name in the file (a
 * declaration, a parameter, an import, a catch clause) and every assignment to one, so a name that
 * is bound or written more than once, or by anything but a `const` or `let` declarator, has no
 * single initializer. Built only when a `.each` site asks.
 */
function bindingsOf(program: Program): Bindings {
  const bindings = new Map<string, Binding>()
  const declare = (name: string, init: Node | null): void => {
    const known = bindings.get(name)
    if (known === undefined) bindings.set(name, { count: 1, init })
    else known.count++
  }
  const declareAll = (pattern: Node | null): void => {
    const names: string[] = []
    patternNames(pattern, names)
    for (const name of names) declare(name, null)
  }
  walk(program, {
    enter(node) {
      switch (node.type) {
        case 'VariableDeclaration':
          for (const declarator of node.declarations) {
            if (declarator.id.type === 'Identifier') {
              declare(declarator.id.name, node.kind === 'var' ? null : declarator.init)
            } else declareAll(declarator.id)
          }
          break
        case 'FunctionDeclaration':
        case 'FunctionExpression':
        case 'TSDeclareFunction':
        case 'ArrowFunctionExpression':
          if ('id' in node && node.id !== null) declare(node.id.name, null)
          for (const param of node.params) declareAll(param)
          break
        case 'ClassDeclaration':
        case 'ClassExpression':
          if (node.id !== null) declare(node.id.name, null)
          break
        case 'ImportDeclaration':
          for (const specifier of node.specifiers) declare(specifier.local.name, null)
          break
        case 'CatchClause':
          declareAll(node.param)
          break
        case 'TSEnumDeclaration':
        case 'TSImportEqualsDeclaration':
          declare(node.id.name, null)
          break
        case 'TSModuleDeclaration':
          if (node.id.type === 'Identifier') declare(node.id.name, null)
          break
        case 'AssignmentExpression':
          declareAll(node.left)
          break
        case 'ForInStatement':
        case 'ForOfStatement':
          if (node.left.type !== 'VariableDeclaration') declareAll(node.left)
          break
        default:
      }
    },
  })
  return bindings
}

/** The initializer of the `const` or `let` a name is declared by, when it is the name's only binding. */
function singleInitializer(bindings: Bindings, name: string): Node | null {
  const binding = bindings.get(name)
  return binding !== undefined && binding.count === 1 ? binding.init : null
}

const UNDEFINED_LIKE: ReadonlySet<string> = new Set(['undefined', 'NaN', 'Infinity'])

/** What a table is resolved through: the lazily built index, and the names being resolved. */
interface TableScope {
  readonly bindings: () => Bindings
  readonly resolving: Set<string>
}

/** The node without a TypeScript wrapper (`as`, `satisfies`, `!`, a parenthesis) around it. */
function unwrapExpression(node: Node): Node {
  let current = node
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSTypeAssertion' ||
    current.type === 'ParenthesizedExpression'
  ) {
    current = current.expression
  }
  return current
}

/** Runs `check` on what a name's single `const` or `let` holds; a name met again while it resolves has none. */
function throughName(scope: TableScope, name: string, check: (init: Node) => boolean): boolean {
  const init = singleInitializer(scope.bindings(), name)
  if (init === null || scope.resolving.has(name)) return false
  scope.resolving.add(name)
  try {
    return check(init)
  } finally {
    scope.resolving.delete(name)
  }
}

/** Whether every element of a provable array is provable. A spread must be of a provable array. */
function arrayFunctionFree(node: Node, scope: TableScope): boolean {
  const inner = unwrapExpression(node)
  if (inner.type === 'Identifier') {
    return throughName(scope, inner.name, (init) => arrayFunctionFree(init, scope))
  }
  return (
    inner.type === 'ArrayExpression' &&
    inner.elements.every(
      (element) =>
        element === null ||
        (element.type === 'SpreadElement'
          ? arrayFunctionFree(element.argument, scope)
          : functionFree(element, scope)),
    )
  )
}

/**
 * Whether a value is provably neither a function nor a class: a primitive or regex literal, a
 * signed number, `undefined`, `NaN` or `Infinity` the file doesn't bind, an array or plain object of
 * such values, or a name whose only binding is a `const` or `let` holding one. A call, a member
 * read, `new`, a parameter, an import, a declaration and an unbound global are not provable.
 */
function functionFree(node: Node, scope: TableScope): boolean {
  const value = unwrapExpression(node)
  switch (value.type) {
    case 'Literal':
      return true
    case 'TemplateLiteral':
      return value.expressions.length === 0
    case 'UnaryExpression':
      return (
        (value.operator === '-' || value.operator === '+') &&
        value.argument.type === 'Literal' &&
        typeof value.argument.value === 'number'
      )
    case 'Identifier':
      return scope.bindings().has(value.name)
        ? throughName(scope, value.name, (init) => functionFree(init, scope))
        : UNDEFINED_LIKE.has(value.name)
    case 'ArrayExpression':
      return arrayFunctionFree(value, scope)
    case 'ObjectExpression':
      return value.properties.every(
        (property) =>
          property.type === 'Property' &&
          property.kind === 'init' &&
          !property.method &&
          (!property.computed || property.key.type === 'Literal') &&
          functionFree(property.value, scope),
      )
    default:
      return false
  }
}

/**
 * Whether a `.each` title can print a function's source: a `%s` in a string (or a template with no
 * expression), a title that isn't one of those, or none that can be found. `%p`, `%o`, `%j`, `%d`
 * and `$name` print `[Function name]` or no source under both compilers.
 */
function titleCanPrintSource(title: Node | undefined): boolean {
  if (title === undefined) return true
  if (title.type === 'Literal' && typeof title.value === 'string') return title.value.includes('%s')
  if (title.type === 'TemplateLiteral' && title.expressions.length === 0) {
    return title.quasis.some((quasi) => (quasi.value.cooked ?? quasi.value.raw).includes('%s'))
  }
  return true
}

function holdsFunctionLiteral(table: Node): boolean {
  let found = false
  walk(table, {
    enter(node) {
      if (found) return this.skip()
      if (
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression' ||
        node.type === 'ClassExpression'
      ) {
        found = true
        this.skip()
      }
    },
  })
  return found
}

function eachFunctionLiteralGuard(
  program: Program,
  sites: readonly EachSite[] | null,
  globals: JestGlobals,
): GuardResult {
  let bindings: Bindings | null = null
  const scope: TableScope = {
    bindings: () => (bindings ??= bindingsOf(program)),
    resolving: new Set(),
  }
  for (const { root, tables, call, title } of sites ?? []) {
    if (!eachRootedAtTestApi(root, globals)) continue
    for (const table of tables) {
      // A table named by a variable is read one hop, to the initializer of its only binding.
      const held =
        table.type === 'Identifier' ? singleInitializer(scope.bindings(), table.name) : null
      if (holdsFunctionLiteral(held ?? table)) {
        return trip(
          'each-function-literal',
          "a .each table holds a function literal, whose source prints as the transformer wrote it and so changes the test's title",
        )
      }
    }
    // A tagged template's titles are `$name` ones, which pretty-format a function under both compilers.
    if (
      call &&
      titleCanPrintSource(title) &&
      !tables.every((table) => functionFree(table, scope))
    ) {
      return trip(
        'each-function-literal',
        "a .each table may hold a function, which a %s title prints as the transformer wrote it and so changes the test's title",
      )
    }
  }
  return PASS
}

/**
 * Whether a stand-in file can go through Oxc. The first guard that trips names itself and why;
 * the file then goes to ts-jest as configured. `emit` is the rule's compiler options.
 */
export function standInGuards(program: Program, emit: EmitOptions, probe: GuardProbe): GuardResult {
  let decorated = false
  let accessor = false
  let exportEquals = false
  let eachSites: EachSite[] | null = null
  const noteEach = (site: EachSite): void => {
    if (eachSites === null) eachSites = []
    eachSites.push(site)
  }
  walk(program, {
    enter(node, parent) {
      if (hasDecorators(node)) decorated = true
      if (node.type === 'AccessorProperty' || node.type === 'TSAbstractAccessorProperty') {
        accessor = true
      } else if (node.type === 'TSExportAssignment') exportEquals = true
      else if (node.type === 'CallExpression') {
        const root = eachObject(node.callee)
        if (root !== null) {
          const outer = parent?.type === 'CallExpression' && parent.callee === node ? parent : null
          noteEach({ root, tables: node.arguments, call: true, title: outer?.arguments[0] })
        }
      } else if (node.type === 'TaggedTemplateExpression') {
        const root = eachObject(node.tag)
        if (root !== null) noteEach({ root, tables: [node.quasi], call: false, title: undefined })
      }
    },
  })
  const legacy = emit.experimentalDecorators === true
  if (decorated && !legacy) {
    return trip(
      'standard-decorators',
      'a decorator without experimentalDecorators is a standard decorator, which Oxc does not lower',
    )
  }
  if (accessor) return trip('accessor', 'an accessor class member, which Oxc does not lower')
  if (exportEquals) {
    return trip(
      'export-equals',
      'export =, which Oxc emits as module.exports and a module-runner file has none',
    )
  }
  const globals = jestGlobalsOf(program)
  const beforeImport = codeBeforeImportGuard(program, emit, globals)
  if (!beforeImport.ok) return beforeImport
  const eachLiteral = eachFunctionLiteralGuard(program, eachSites, globals)
  if (!eachLiteral.ok) return eachLiteral
  const namespaces = namespaceGuard(program)
  if (!namespaces.ok) return namespaces
  const ambient = ambientConstEnums(program.body)
  const ambientUse = firstValueUse(program, ambient.names)
  if (ambientUse !== undefined) {
    return trip(
      'declare-const-enum',
      `the ambient const enum ${ambientUse} is used as a value, which TypeScript inlines and Oxc leaves`,
    )
  }
  const constEnumImport = constEnumImportGuard(program, emit, probe, ambient)
  if (!constEnumImport.ok) return constEnumImport
  const declarationOnly = declarationOnlyGuard(program, probe)
  if (!declarationOnly.ok) return declarationOnly
  if (decorated) {
    const order = decoratorOrderGuard(program)
    if (!order.ok) return order
  }
  return decorated && legacy && emit.emitDecoratorMetadata === true
    ? metadataGuard(program, probe)
    : PASS
}
