// The tsconfig-to-Oxc mapping for a ts-jest rule Provino runs itself, over the builder the general
// path uses (`internal/oxc-options.ts`). It differs where ts-jest does: an unset `target` is ES2015
// (ts-jest's `config-set.js` L432-433), so fields are assigned, the classic and automatic JSX
// runtimes add no development helpers unless `react-jsxdev` asks (tsc adds no `__source` or
// `__self`), and `strictNullChecks` is always set, because Oxc's own default (on) is not tsc's.
import type { TransformOptions } from 'oxc-transform'
import {
  definesClassFields,
  jsxFromEmit,
  type OxcRoute,
  oxcEmitOptions,
} from '../../internal/oxc-options.ts'
import type { EmitOptions } from '../../internal/tsconfig.ts'

/** The language and source type the pipeline routed a file to. */
export type StandInRoute = OxcRoute

/** Whether ts-jest's compile defines class fields: the option, else by `target`, unset meaning ES2015. */
export function standInDefinesFields(emit: EmitOptions): boolean {
  return definesClassFields(emit, false)
}

/**
 * Whether TypeScript's CommonJS emit starts `filename` with `"use strict"`: under `alwaysStrict`,
 * and for a file it reads as a module whatever its syntax (`.cts` always, every
 * non-declaration file under `moduleDetection: force`).
 */
export function standInEmitsStrict(
  standIn: { readonly alwaysStrict: boolean; readonly moduleDetectionForce: boolean },
  filename: string,
): boolean {
  return standIn.alwaysStrict || standIn.moduleDetectionForce || filename.endsWith('.cts')
}

/**
 * Oxc's options for a file of a ts-jest rule. Nothing is lowered (`target: 'esnext'`); `target`
 * is read only for the class-field default. `module`, `paths`, `esModuleInterop`, `importHelpers`,
 * source-map options and strictness flags change no emit here (the plan documents each), and
 * `optimizeConstEnums` stays off, so a `const enum` is a runtime object other files can import.
 * `strictNullChecks` is the option, else `strict`, else off (the plan resolves it per TypeScript
 * version before it gets here).
 */
export function standInOxcOptions(route: StandInRoute, emit: EmitOptions): TransformOptions {
  return oxcEmitOptions({
    route,
    emit,
    jsx: jsxFromEmit(emit, {
      classic: false,
      automatic: emit.jsx?.toLowerCase() === 'react-jsxdev',
    }),
    onlyRemoveTypeImports: emit.verbatimModuleSyntax === true || emit.preserveValueImports === true,
    defineFields: standInDefinesFields(emit),
    strictNullChecks: emit.strictNullChecks ?? emit.strict === true,
  })
}
