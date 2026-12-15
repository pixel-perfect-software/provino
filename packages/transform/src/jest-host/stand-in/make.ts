// What the pipeline asks of a ts-jest rule Provino runs itself, as decisions: the pipeline never
// reads a compiler option. Everything that depends on how ts-jest compiles (which files it leaves
// alone, how Oxc is set up to match, the guards, the hoister's factory rule, the strict directive)
// is answered here from the plan.
import type { HoistPolicy } from '@provino/types'
import type { Program } from 'oxc-parser'
import type { TransformOptions } from 'oxc-transform'
import type { BlankOptions } from '../../blank.ts'
import { blankOptions } from '../../internal/oxc-options.ts'
import type { KeyContext } from '../key/context.ts'
import {
  type StandInRoute,
  standInDefinesFields,
  standInEmitsStrict,
  standInOxcOptions,
} from './emit.ts'
import { type GuardResult, standInGuards } from './guards.ts'
import type { StandInRule } from './plan.ts'
import { createGuardProbe, type StandInProbe, type SurfaceTable } from './probe.ts'

/**
 * A ts-jest rule Provino compiles itself, as the pipeline uses it per file. A file a guard or Oxc
 * rejects goes back to the transformer.
 * @public
 */
export interface StandIn {
  /** A hash of every input the plan read; part of a file's key. */
  readonly digest: string
  /** Whether JavaScript files are compiled too; when off they run as written. */
  readonly compilesJavaScript: boolean
  /**
   * A hash of the project files the guards read for `filename` (what its imports name, and whether
   * they exist), so a key that includes it changes when one of them does.
   */
  readsImports(filename: string, source: string): string
  /** Oxc's options for a file routed as `route`. */
  oxcOptions(route: StandInRoute): TransformOptions
  /** The in-place strip's options for a file of `sourceType`. */
  stripOptions(sourceType: StandInRoute['sourceType']): BlankOptions
  /** Whether `program`, the parse of `filename`, can go through Oxc. */
  check(program: Program, filename: string): GuardResult
  /** `base` without the factory check the real transformer does not make, under another id. */
  hoistPolicy(base: HoistPolicy | null): HoistPolicy | null
  /** Whether the compiled CommonJS of `filename` starts with `"use strict"`. */
  strictDirective(filename: string): boolean
}

/** Makes the stand-in for a planned rule; `ctx` is the host's, so its memos serve every file. */
export function makeStandIn(plan: StandInRule, ctx: KeyContext): StandIn {
  const surfaces: SurfaceTable = new Map()
  // One probe at a time: the key and the guards of a file read through the same one.
  let last: { readonly filename: string; readonly probe: StandInProbe } | undefined
  const probeOf = (filename: string): StandInProbe => {
    if (last?.filename !== filename) {
      last = { filename, probe: createGuardProbe(ctx, filename, plan.tsconfig, surfaces) }
    }
    return last.probe
  }
  let hoisted: { readonly from: HoistPolicy; readonly to: HoistPolicy } | undefined
  return {
    digest: plan.digest,
    compilesJavaScript: plan.emit.allowJs === true,
    readsImports: (filename, source) => probeOf(filename).reads(source),
    oxcOptions: (route) => standInOxcOptions(route, plan.emit),
    stripOptions: (sourceType) =>
      blankOptions(
        plan.emit,
        standInDefinesFields(plan.emit),
        plan.emit.verbatimModuleSyntax === true || plan.emit.preserveValueImports === true,
        sourceType,
      ),
    check: (program, filename) => standInGuards(program, plan.emit, probeOf(filename)),
    // ts-jest hoists the same calls but checks no factory (hoist-jest.js), so a factory may read
    // anything. A different id keeps the cache entries apart.
    hoistPolicy(base) {
      if (base === null) return null
      if (hoisted?.from !== base) {
        hoisted = {
          from: base,
          to: { ...base, id: `${base.id}+no-factory-check`, factoryReferences: 'allow' },
        }
      }
      return hoisted.to
    },
    strictDirective: (filename) => standInEmitsStrict(plan, filename),
  }
}
