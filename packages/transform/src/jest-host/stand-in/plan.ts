// Whether a ts-jest rule can run through Provino's own pipeline, decided once per rule from what
// ts-jest 29.4.15 would do with its options and tsconfig. Every row names the source line it was
// read from (`legacy/config/config-set.js` is `config-set`, `legacy/ts-jest-transformer.js` is
// `transformer`, `legacy/compiler/ts-compiler.js` is `compiler`). Pure over a `KeyContext`.
import type { JsonValue, SerializedTransform } from '@provino/types'
import { type EmitOptions, pickEmitOptions } from '../../internal/tsconfig.ts'
import { createInputList, isDeclined, type KeyContext, type PackageRef } from '../key/context.ts'
import { asRecord, configCwd, fromConfigCwd, packageNameOf, rootDirOf } from '../key/recipe.ts'
import { inLine } from '../key/recognize.ts'
import { tsJestRecipe } from '../key/ts-jest.ts'
import {
  emptyTsconfig,
  findTsconfig,
  mergeInlineOptions,
  readTsconfig,
  type TsconfigInfo,
} from '../key/tsconfig-chain.ts'
import type { TsJestMode } from './opt-out.ts'

/** What a rule needs to be planned: the rule, the project's config and the recognised package. */
export interface StandInInput {
  readonly rule: SerializedTransform
  readonly config: Readonly<Record<string, JsonValue>>
  readonly pkg: PackageRef
  readonly mode: TsJestMode
}

/** A rule Provino runs itself, with the options its files are transformed by. */
export interface StandInRule {
  readonly kind: 'stand-in'
  /**
   * The compiler options that change emit, with `extends` and the inline object applied and
   * `strictNullChecks` resolved to its computed value (it decides decorator metadata).
   */
  readonly emit: EmitOptions
  /** Whether `allowJs` is on: with it off ts-jest returns JS files unchanged (compiler L286-291). */
  readonly allowJs: boolean
  /** Whether TypeScript's `alwaysStrict` is on, so a script file gets `"use strict"`. */
  readonly alwaysStrict: boolean
  /** `stringifyContentPathRegex` patterns: a matching file is ts-jest's (transformer L170-180). */
  readonly keep: readonly string[]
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
  const { rule, config, pkg } = input
  if (input.mode === 'run') return keep('the project sets "provino": { "tsJest": "run" }')
  // The release lines whose source was read (the cache key's recipe has the same list).
  if (!tsJestRecipe.versions.some((line) => inLine(pkg.version, line))) {
    return keep(`ts-jest ${pkg.version}: that version's source was not read`)
  }
  const cwd = configCwd(config, ctx)
  const rootDir = rootDirOf(config, cwd)
  // config-set L81-97 (via the transformer): the rule's options over `globals['ts-jest']`.
  const globalOptions = asRecord(asRecord(config.globals)?.['ts-jest']) ?? {}
  const options = { ...globalOptions, ...(asRecord(rule.options) ?? {}) }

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
  const inputs = createInputList(ctx)
  // transformer L226-242: `TS_JEST_HOOKS` names a file ts-jest runs.
  const hooks = inputs.env('TS_JEST_HOOKS')
  if (hooks !== undefined && hooks !== '') return keep('TS_JEST_HOOKS names a hooks file')
  // config-set L388-395: a string pattern; anything else can't be read from a serialized option.
  const stringify = options.stringifyContentPathRegex
  if (stringify !== undefined && stringify !== null && typeof stringify !== 'string') {
    return keep('stringifyContentPathRegex is not a pattern string')
  }
  inputs.value('ts-jest', pkg.version)
  inputs.value('options', JSON.stringify([options.tsconfig ?? null, stringify ?? null]))

  // config-set L320-322 and L509-533: a `tsconfig` path names the config, anything else finds the
  // nearest `tsconfig.json` from `rootDir`; an inline object is merged over it (L528-531).
  const tsconfigOption = options.tsconfig
  const tsconfigPath =
    typeof tsconfigOption === 'string'
      ? fromConfigCwd(tsconfigOption, rootDir, cwd)
      : findTsconfig(ctx, rootDir, inputs)
  let tsconfig: TsconfigInfo
  if (tsconfigPath === null) {
    tsconfig = emptyTsconfig(rootDir)
  } else {
    const read = readTsconfig(ctx, tsconfigPath, inputs)
    if (isDeclined(read)) return keep(read.declined)
    tsconfig = read
  }
  const inline = typeof tsconfigOption === 'object' ? asRecord(tsconfigOption) : null
  if (inline !== null) {
    if ('extends' in inline) return keep('an inline tsconfig with extends')
    inputs.value('tsconfig', JSON.stringify(inline))
    tsconfig = mergeInlineOptions(tsconfig, inline)
  }
  const picked = pickEmitOptions(tsconfig.compilerOptions)

  // The compiler's version decides two defaults (TypeScript 6 turned both on).
  const compilerName = packageNameOf('typescript')
  const compiler =
    ctx.packageNamed(compilerName, pkg.dir) ?? ctx.packageNamed(compilerName, rootDir)
  if (compiler === null) return keep('typescript cannot be found')
  inputs.value('typescript', compiler.version)
  const typescriptMajor = majorOf(compiler.version)
  const emit: EmitOptions = {
    ...picked,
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
    allowJs: emit.allowJs === true,
    alwaysStrict: alwaysStrictOf(picked, typescriptMajor),
    keep: typeof stringify === 'string' && stringify !== '' ? [stringify] : [],
    digest: inputs.digest(),
    tsconfig,
  }
}
