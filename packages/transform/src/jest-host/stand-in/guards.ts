// Guards for one file of a stand-in rule: syntax Oxc can't reproduce the way ts-jest's whole
// TypeScript program does. A tripped guard sends only that file to ts-jest. Pure over a parsed
// program and a probe for the two things a single file can't tell (what a relative import's name
// is, and whether a relative module has only a declaration file).
import type {
  Class,
  Function as FunctionNode,
  Node,
  ParamPattern,
  Program,
  Statement,
  TSType,
} from 'oxc-parser'
import { walk } from 'oxc-walker'
import type { EmitOptions } from '../../internal/tsconfig.ts'
import { type ImportBinding, isImportReference, walkProgram } from '../../runner/analyse.ts'

/** What a relative import's name declares in the module it comes from. */
export type ImportedDeclaration = 'class' | 'interface' | 'enum' | 'alias' | 'unknown'

/** The reads a guard can't make from one file; the host wires them to the import graph. */
export interface GuardProbe {
  /** What `name` is in the module `specifier` (a relative one) names; `unknown` when it can't be read. */
  classify(specifier: string, name: string): ImportedDeclaration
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
  | 'declaration-only-import'
  | 'metadata'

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

// --- G4: namespaces ---

function namespaceName(id: Node): string | null {
  if (id.type === 'Identifier') return id.name
  if (id.type === 'TSQualifiedName') return namespaceName(id.left)
  return null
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
        return (
          !declaration.declare &&
          declaration.body?.type === 'TSModuleBlock' &&
          isInstantiated(declaration.body.body)
        )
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
    if (declaration?.type !== 'TSModuleDeclaration' || declaration.declare) continue
    const body = declaration.body
    if (body?.type !== 'TSModuleBlock' || !isInstantiated(body.body)) continue
    const name = namespaceName(declaration.id)
    if (name === null) continue
    if (seen.has(name)) {
      return `the namespace ${name} is declared twice and Oxc gives each its own scope`
    }
    seen.add(name)
    const inner = namespaceProblem(body.body, true)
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
    const instantiated = statements.some((statement) => {
      const declaration = declarationOf(statement)
      return (
        declaration?.type === 'TSModuleDeclaration' &&
        !declaration.declare &&
        declaration.body?.type === 'TSModuleBlock' &&
        isInstantiated(declaration.body.body)
      )
    })
    if (instantiated) {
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

/** The names among `names` the program refers to in a value position (types and `declare` skipped). */
function valueUses(program: Program, names: ReadonlySet<string>): Set<string> {
  const used = new Set<string>()
  if (names.size === 0) return used
  const bindings = new Map<string, ImportBinding>()
  for (const name of names) bindings.set(name, { index: 0, imported: null })
  for (const reference of walkProgram(program, bindings, { typescript: true }).references) {
    if (isImportReference(reference)) used.add(reference.name)
  }
  return used
}

// --- G7 ---

function declareConstEnumNames(statements: readonly Statement[]): Set<string> {
  const names = new Set<string>()
  for (const statement of statements) {
    const declaration = declarationOf(statement)
    if (declaration?.type === 'TSEnumDeclaration' && declaration.const && declaration.declare) {
      names.add(declaration.id.name)
    }
  }
  return names
}

// --- G8 ---

function declarationOnlyGuard(program: Program, probe: GuardProbe): GuardResult {
  const verdicts = new Map<string, boolean>()
  const only = (specifier: string): boolean => {
    if (!isRelative(specifier)) return false
    let known = verdicts.get(specifier)
    if (known === undefined) {
      known = probe.declarationOnly(specifier)
      verdicts.set(specifier, known)
    }
    return known
  }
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
  const used = valueUses(program, new Set(locals.keys()))
  for (const name of used) {
    return trip(
      'declaration-only-import',
      `${name} is used as a value but ${locals.get(name)} has only a declaration file`,
    )
  }
  return PASS
}

// --- G5: decorator metadata ---

/** An imported name: where it came from, and what it was called there (`null` for a namespace). */
interface ImportedName {
  readonly specifier: string
  readonly imported: string | null
  readonly typeOnly: boolean
}

interface FileNames {
  readonly imports: ReadonlyMap<string, ImportedName>
  /** What each type-or-class name declared in the file is. */
  readonly locals: ReadonlyMap<string, ImportedDeclaration>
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
  const locals = new Map<string, ImportedDeclaration>()
  const note = (name: string, kind: ImportedDeclaration): void => {
    const known = locals.get(name)
    // An enum or alias can't merge into a class or interface, so it decides.
    if (known === undefined || kind === 'enum' || kind === 'alias') locals.set(name, kind)
  }
  walk(program, {
    enter(node) {
      switch (node.type) {
        case 'ClassDeclaration':
          if (node.id !== null) note(node.id.name, 'class')
          break
        case 'TSInterfaceDeclaration':
          note(node.id.name, 'interface')
          break
        case 'TSEnumDeclaration':
          note(node.id.name, 'enum')
          break
        case 'TSTypeAliasDeclaration':
          note(node.id.name, 'alias')
          break
        default:
      }
    },
  })
  return { imports, locals }
}

function leftmost(name: Node): string | null {
  if (name.type === 'Identifier') return name.name
  if (name.type === 'TSQualifiedName') return leftmost(name.left)
  return null
}

function rightmost(name: Node): string | null {
  if (name.type === 'Identifier') return name.name
  if (name.type === 'TSQualifiedName') return name.right.name
  return null
}

/** Why Oxc's metadata for `type` may differ from TypeScript's, or `null` when it can't. */
function metadataProblem(type: TSType, names: FileNames, probe: GuardProbe): string | null {
  switch (type.type) {
    case 'TSParenthesizedType':
      return metadataProblem(type.typeAnnotation, names, probe)
    case 'TSUnionType':
    case 'TSIntersectionType': {
      for (const member of type.types) {
        const inner = unwrap(member)
        if (
          inner.type === 'TSTypeReference' ||
          inner.type === 'TSUnionType' ||
          inner.type === 'TSIntersectionType'
        ) {
          if (inner.type === 'TSTypeReference' || containsReference(inner)) {
            return 'a union or intersection holds a type reference, which TypeScript serializes by what it resolves to'
          }
        }
      }
      return null
    }
    case 'TSTypeReference': {
      const first = leftmost(type.typeName)
      if (first === null) return null
      const imported = names.imports.get(first)
      if (imported !== undefined) {
        if (imported.typeOnly || !isRelative(imported.specifier)) return null
        const name =
          type.typeName.type === 'Identifier' ? imported.imported : rightmost(type.typeName)
        if (name === null) return null
        return importedProblem(first, probe.classify(imported.specifier, name), imported.specifier)
      }
      if (type.typeName.type !== 'Identifier') return null
      const local = names.locals.get(first)
      if (local === 'enum' || local === 'alias') {
        return `${first} is ${local === 'enum' ? 'an enum' : 'a type alias'}, which Oxc serializes as Object`
      }
      return null
    }
    default:
      return null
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
): string | null {
  if (kind === 'class' || kind === 'interface') return null
  const what =
    kind === 'unknown' ? 'cannot be read' : `is ${kind === 'enum' ? 'an enum' : 'a type alias'}`
  return `${local} from ${specifier} ${what}, so its decorator metadata cannot be known`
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

/**
 * Whether a stand-in file can go through Oxc. The first guard that trips names itself and why;
 * the file then goes to ts-jest as configured. `emit` is the rule's compiler options.
 */
export function standInGuards(program: Program, emit: EmitOptions, probe: GuardProbe): GuardResult {
  let decorated = false
  let accessor = false
  let exportEquals = false
  walk(program, {
    enter(node) {
      if (hasDecorators(node)) decorated = true
      if (node.type === 'AccessorProperty' || node.type === 'TSAbstractAccessorProperty') {
        accessor = true
      } else if (node.type === 'TSExportAssignment') exportEquals = true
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
  const namespaces = namespaceGuard(program)
  if (!namespaces.ok) return namespaces
  const constEnums = declareConstEnumNames(program.body)
  for (const name of valueUses(program, constEnums)) {
    return trip(
      'declare-const-enum',
      `the ambient const enum ${name} is used as a value, which TypeScript inlines and Oxc leaves`,
    )
  }
  const declarationOnly = declarationOnlyGuard(program, probe)
  if (!declarationOnly.ok) return declarationOnly
  return legacy && emit.emitDecoratorMetadata === true ? metadataGuard(program, probe) : PASS
}
