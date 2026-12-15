// Whether a ts-jest rule can run through Provino's own pipeline, decided once per rule from what
// ts-jest 29.4.15 would do with its options and tsconfig. Every row names the source line it was
// read from (`config-set` is `legacy/config/config-set.js`, `compiler` is
// `legacy/compiler/ts-compiler.js`; the transformer's file is named in full). Pure over a `KeyContext`.
import type { JsonValue, SerializedTransform } from '@provino/types'
import { type EmitOptions, pickEmitOptions } from '../../internal/tsconfig.ts'
import { createInputList, isDeclined, type KeyContext, type PackageRef } from '../key/context.ts'
import { asRecord, configCwd, rootDirOf } from '../key/recipe.ts'
import { inLine } from '../key/recognize.ts'
import { readTsJestSetup, tsJestRecipe } from '../key/ts-jest.ts'
import type { TsconfigInfo } from '../key/tsconfig-chain.ts'
import { readTsJestMode } from './opt-out.ts'

/**
 * What a rule needs to be planned: the rule, the project's config and the recognised package. The
 * project's own choice (`provino.tsJest`) is read from the nearest package.json above its `rootDir`.
 */
export interface StandInInput {
  readonly rule: SerializedTransform
  readonly config: Readonly<Record<string, JsonValue>>
  readonly pkg: PackageRef
}

/** A rule Provino runs itself, with the options its files are transformed by. */
export interface StandInRule {
  readonly kind: 'stand-in'
  /**
   * The compiler options that change emit, with `extends` and the inline object applied and
   * `strictNullChecks` resolved to its computed value (it decides decorator metadata).
   */
  readonly emit: EmitOptions
  /** Whether TypeScript's `alwaysStrict` is on, so a script file gets `"use strict"`. */
  readonly alwaysStrict: boolean
  /** Whether `moduleDetection` is `force`, which makes every non-declaration file a module. */
  readonly moduleDetectionForce: boolean
  /** `stringifyContentPathRegex` patterns: a matching file is ts-jest's (ts-jest-transformer.js L170-180). */
  readonly stringifyPatterns: readonly string[]
  /** A hash of every input read, for the host's fingerprint. */
  readonly digest: string
  /** The tsconfig the options came from, for the import closure of a file whose key needs it. */
  readonly tsconfig: TsconfigInfo
}

/** A rule that keeps ts-jest as it is, and why. */
export interface StandInKeep {
  readonly kind: 'keep'
  readonly reason: string
}

export type StandInPlan = StandInRule | StandInKeep

function keep(reason: string): StandInKeep {
  return { kind: 'keep', reason }
}

function majorOf(version: string): number {
  return Number(/^(\d+)\./.exec(version)?.[1] ?? 0)
}

/** TypeScript's computed `alwaysStrict`: false only when set so from 6, else the option or `strict`. */
function alwaysStrictOf(emit: EmitOptions, typescriptMajor: number): boolean {
  if (typescriptMajor >= 6) return emit.alwaysStrict !== false
  return emit.alwaysStrict ?? emit.strict === true
}

/** TypeScript's computed `strictNullChecks`: the option, else `strict` (on by default from 6). */
function strictNullChecksOf(emit: EmitOptions, typescriptMajor: number): boolean {
  if (emit.strictNullChecks !== undefined) return emit.strictNullChecks
  return typescriptMajor >= 6 ? emit.strict !== false : emit.strict === true
}

/** Whether any group of ts-jest's `astTransformers` holds a transformer (config-set L334-387). */
function hasAstTransformers(value: unknown): boolean {
  if (!value) return false
  const groups = asRecord(value)
  if (groups === null) return true
  return Object.values(groups).some((group) => !Array.isArray(group) || group.length > 0)
}

/**
 * Plans one recognised ts-jest rule. A rule is `keep` when ts-jest does something Provino's
 * pipeline can't (Babel after TypeScript, AST transformers, another compiler, hooks, raw JSX,
 * CommonJS interop it doesn't emit), when an input can't be read, and when the project asks
 * for ts-jest; anything else is a `stand-in`.
 */
export function planTsJestStandIn(input: StandInInput, ctx: KeyContext): StandInPlan {
  const { pkg } = input
  // A key that can't be read keeps ts-jest too: the CLI reports it before a run.
  const mode = readTsJestMode(rootDirOf(input.config, configCwd(input.config, ctx)), ctx.readText)
  if (!mode.ok) return keep(mode.message)
  if (mode.mode === 'run') return keep('the project sets "provino": { "tsJest": "run" }')
  // The release lines whose source was read (the cache key's recipe has the same list).
  if (!tsJestRecipe.versions.some((line) => inLine(pkg.version, line))) {
    return keep(`ts-jest ${pkg.version}: that version's source was not read`)
  }
  const inputs = createInputList(ctx)
  // The options, the compiler and the tsconfig are read as the cache key reads them, so the two
  // never disagree about which config a file compiles under. A deprecated option name declines
  // there: ts-jest rewrites it before it reads the options.
  const setup = readTsJestSetup(input, ctx, inputs)
  if (isDeclined(setup)) return keep(setup.declined)
  const { options, tsconfig } = setup

  // config-set L250-285: `babelConfig` runs babel-jest after TypeScript.
  if (options.babelConfig) return keep('babelConfig runs Babel after TypeScript')
  // config-set L334-387.
  if (hasAstTransformers(options.astTransformers)) {
    return keep('astTransformers rewrite the syntax tree')
  }
  // config-set L203: a `compiler` other than typescript is a patched compiler.
  if (options.compiler !== undefined && options.compiler !== 'typescript') {
    return keep(`the compiler ${String(options.compiler)} may carry plugins`)
  }
  // ts-jest-transformer.js L226-242: `TS_JEST_HOOKS` names a file ts-jest runs.
  const hooks = inputs.env('TS_JEST_HOOKS')
  if (hooks !== undefined && hooks !== '') return keep('TS_JEST_HOOKS names a hooks file')
  // config-set L388-395: a string pattern; anything else can't be read from a serialized option.
  const stringify = options.stringifyContentPathRegex
  if (stringify !== undefined && stringify !== null && typeof stringify !== 'string') {
    return keep('stringifyContentPathRegex is not a pattern string')
  }
  inputs.value('ts-jest', pkg.version)
  // The tsconfig, inline or by path, is already an input of the setup.
  inputs.value('stringifyContentPathRegex', JSON.stringify(stringify ?? null))
  const picked = pickEmitOptions(tsconfig.compilerOptions)
  const typescriptMajor = majorOf(setup.compilerVersion)
  const typescriptMinor = Number(/^\d+\.(\d+)/.exec(setup.compilerVersion)?.[1] ?? 0)
  // TypeScript 5.5 removed `preserveValueImports` (TS5102): it is ignored at emit from there on.
  const { preserveValueImports, ...rest } = picked
  const removedPreserve = typescriptMajor > 5 || (typescriptMajor === 5 && typescriptMinor >= 5)
  // ts-jest's own `isolatedModules` option (config-set L216-228) wins over the tsconfig's.
  const isolatedModules =
    typeof options.isolatedModules === 'boolean' ? options.isolatedModules : picked.isolatedModules
  const emit: EmitOptions = {
    ...rest,
    ...(isolatedModules === undefined ? {} : { isolatedModules }),
    ...(removedPreserve || preserveValueImports === undefined ? {} : { preserveValueImports }),
    strictNullChecks: strictNullChecksOf(picked, typescriptMajor),
  }

  // compiler L138-147 forces `module: CommonJS`, where TypeScript 5's `esModuleInterop` default is
  // off and only an explicit true counts; TypeScript 6's default is on (typescript.js 6.0.3, the
  // `esModuleInterop` computed option, L22053-22059).
  if (
    emit.esModuleInterop === false ||
    (emit.esModuleInterop === undefined && typescriptMajor < 6)
  ) {
    return keep('esModuleInterop is off, so TypeScript emits its own namespace interop helpers')
  }
  const jsx = emit.jsx?.toLowerCase()
  if (jsx === 'preserve' || jsx === 'react-native') {
    return keep(`jsx: ${emit.jsx} makes ts-jest emit JSX as written`)
  }
  if (emit.importsNotUsedAsValues === 'preserve' || emit.importsNotUsedAsValues === 'error') {
    return keep(`importsNotUsedAsValues: ${emit.importsNotUsedAsValues} keeps imports Oxc removes`)
  }
  return {
    kind: 'stand-in',
    emit,
    alwaysStrict: alwaysStrictOf(picked, typescriptMajor),
    moduleDetectionForce: picked.moduleDetection?.toLowerCase() === 'force',
    stringifyPatterns: typeof stringify === 'string' && stringify !== '' ? [stringify] : [],
    digest: inputs.digest(),
    tsconfig,
  }
}
