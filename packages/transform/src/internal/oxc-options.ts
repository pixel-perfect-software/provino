// The tsconfig-to-Oxc mapping both transform paths share: the general path (`pipeline.ts`) and a
// ts-jest rule Provino runs itself (`jest-host/stand-in/emit.ts`). They differ in four inputs only,
// which each caller passes: what an unset `target` means for class fields, whether the JSX helpers
// add development information, whether `strictNullChecks` is set for decorator metadata, and which
// imports are kept.
import type { JsxOptions, TransformOptions } from 'oxc-transform'
import type { BlankOptions } from '../blank.ts'
import type { EmitOptions } from './tsconfig.ts'

/** The language and source type a file was routed to. */
export interface OxcRoute {
  readonly lang: NonNullable<TransformOptions['lang']>
  readonly sourceType: NonNullable<TransformOptions['sourceType']>
}

// Targets before ES2022, where TypeScript's `useDefineForClassFields` defaults to false (ES6 is ES2015).
const PRE_ES2022 = /^es(?:3|5|6|201[5-9]|202[01])$/i

/**
 * TypeScript's `useDefineForClassFields`: the option, else by `target`. `unsetTarget` is the answer
 * for a config with no target: the general path follows TypeScript 6 (defined), a ts-jest rule
 * follows ts-jest, which sets ES2015 (assigned).
 */
export function definesClassFields(emit: EmitOptions, unsetTarget: boolean): boolean {
  if (emit.useDefineForClassFields !== undefined) return emit.useDefineForClassFields
  return emit.target === undefined ? unsetTarget : !PRE_ES2022.test(emit.target)
}

/** Whether the JSX helpers add development information, per runtime. */
export interface JsxDevelopment {
  readonly classic: boolean
  readonly automatic: boolean
}

/** Oxc's JSX options from `jsx`, `jsxFactory`, `jsxFragmentFactory`, `reactNamespace` and `jsxImportSource`. */
export function jsxFromEmit(emit: EmitOptions, development: JsxDevelopment): JsxOptions {
  if (emit.jsx?.toLowerCase() === 'react') {
    // tsc's `reactNamespace` names the object of the default factory and fragment.
    const factory =
      emit.jsxFactory ??
      (emit.reactNamespace === undefined ? undefined : `${emit.reactNamespace}.createElement`)
    const fragment =
      emit.jsxFragmentFactory ??
      (emit.reactNamespace === undefined ? undefined : `${emit.reactNamespace}.Fragment`)
    return {
      runtime: 'classic',
      development: development.classic,
      ...(factory === undefined ? {} : { pragma: factory }),
      ...(fragment === undefined ? {} : { pragmaFrag: fragment }),
    }
  }
  return {
    runtime: 'automatic',
    development: development.automatic,
    ...(emit.jsxImportSource === undefined ? {} : { importSource: emit.jsxImportSource }),
  }
}

/** What differs between the two paths. */
export interface OxcEmitInput {
  readonly route: OxcRoute
  readonly emit: EmitOptions
  readonly jsx: JsxOptions
  readonly onlyRemoveTypeImports: boolean
  readonly defineFields: boolean
  /** Passed to the decorator transform when set; `undefined` leaves Oxc's own default. */
  readonly strictNullChecks: boolean | undefined
}

/** Oxc's transform options for one file; nothing is lowered (`target: 'esnext'`). */
export function oxcEmitOptions(input: OxcEmitInput): TransformOptions {
  const { route, emit, defineFields } = input
  return {
    lang: route.lang,
    sourceType: route.sourceType,
    target: 'esnext',
    sourcemap: true,
    jsx: input.jsx,
    typescript: {
      onlyRemoveTypeImports: input.onlyRemoveTypeImports,
      ...(defineFields ? {} : { removeClassFieldsWithoutInitializer: true }),
    },
    ...(defineFields ? {} : { assumptions: { setPublicClassFields: true } }),
    ...(emit.experimentalDecorators === true
      ? {
          decorator: {
            legacy: true,
            emitDecoratorMetadata: emit.emitDecoratorMetadata === true,
            ...(input.strictNullChecks === undefined
              ? {}
              : { strictNullChecks: input.strictNullChecks }),
          },
        }
      : {}),
  }
}

/**
 * The in-place strip's options for a file: what Oxc's transform would rewrite, so the strip leaves
 * it to Oxc. `onlyRemoveTypeImports` and `defineFields` are the caller's, as for `oxcEmitOptions`.
 */
export function blankOptions(
  emit: EmitOptions,
  defineFields: boolean,
  onlyRemoveTypeImports: boolean,
  sourceType: OxcRoute['sourceType'],
): BlankOptions {
  return {
    onlyRemoveTypeImports,
    legacyDecorators: emit.experimentalDecorators === true,
    defineClassFields: defineFields,
    sourceType: sourceType === 'commonjs' ? 'commonjs' : 'module',
  }
}
