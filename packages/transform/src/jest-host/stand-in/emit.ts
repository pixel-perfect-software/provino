// The tsconfig-to-Oxc mapping for a ts-jest rule Provino runs itself. It differs from the general
// path's (`pipeline.ts`) where ts-jest does: an unset `target` is ES2015 (ts-jest's
// `config-set.js` L432-433), so fields are assigned, and the classic and automatic JSX runtimes
// add no development helpers unless `react-jsxdev` asks (tsc adds no `__source`/`__self`).
import type { TransformOptions } from 'oxc-transform'
import type { EmitOptions } from '../../internal/tsconfig.ts'

/** The language and source type the pipeline routed a file to. */
export interface StandInRoute {
  readonly lang: NonNullable<TransformOptions['lang']>
  readonly sourceType: NonNullable<TransformOptions['sourceType']>
}

// Targets before ES2022, where TypeScript's `useDefineForClassFields` defaults to false (ES6 is ES2015).
const PRE_ES2022 = /^es(?:3|5|6|201[5-9]|202[01])$/i

/**
 * TypeScript's `useDefineForClassFields` as ts-jest runs it: the option, else by `target`, which
 * ts-jest sets to ES2015 when the config has none, so unset means assigned.
 */
export function standInDefinesFields(emit: EmitOptions): boolean {
  if (emit.useDefineForClassFields !== undefined) return emit.useDefineForClassFields
  return emit.target !== undefined && !PRE_ES2022.test(emit.target)
}

function jsxOptions(emit: EmitOptions): NonNullable<TransformOptions['jsx']> {
  const kind = emit.jsx?.toLowerCase()
  if (kind === 'react') {
    return {
      runtime: 'classic',
      development: false,
      ...(emit.jsxFactory === undefined ? {} : { pragma: emit.jsxFactory }),
      ...(emit.jsxFragmentFactory === undefined ? {} : { pragmaFrag: emit.jsxFragmentFactory }),
    }
  }
  return {
    runtime: 'automatic',
    development: kind === 'react-jsxdev',
    ...(emit.jsxImportSource === undefined ? {} : { importSource: emit.jsxImportSource }),
  }
}

/**
 * Oxc's options for a file of a ts-jest rule. Nothing is lowered (`target: 'esnext'`); `target`
 * is read only for the class-field default. `module`, `paths`, `esModuleInterop`, `importHelpers`,
 * source-map options and strictness flags change no emit here (the plan documents each), and
 * `optimizeConstEnums` stays off, so a `const enum` is a runtime object other files can import.
 */
export function standInOxcOptions(route: StandInRoute, emit: EmitOptions): TransformOptions {
  const define = standInDefinesFields(emit)
  return {
    lang: route.lang,
    sourceType: route.sourceType,
    target: 'esnext',
    sourcemap: true,
    jsx: jsxOptions(emit),
    typescript: {
      onlyRemoveTypeImports:
        emit.verbatimModuleSyntax === true || emit.preserveValueImports === true,
      ...(define ? {} : { removeClassFieldsWithoutInitializer: true }),
    },
    ...(define ? {} : { assumptions: { setPublicClassFields: true } }),
    ...(emit.experimentalDecorators === true
      ? {
          decorator: {
            legacy: true,
            emitDecoratorMetadata: emit.emitDecoratorMetadata === true,
            ...(emit.strictNullChecks === undefined
              ? {}
              : { strictNullChecks: emit.strictNullChecks }),
          },
        }
      : {}),
  }
}
