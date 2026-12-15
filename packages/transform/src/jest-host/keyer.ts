// What a Jest transformer host knows about its rules without loading a transformer: which rule
// takes a file, the fingerprint of the setup, the stand-in plan of a ts-jest rule and the cache key
// of a recognised transformer (`key/`). The real host and the remote host (the worker's side of the
// transform service) both build on it, so a key made in a worker is the key the service's host would
// make, and a warm hit needs no round trip and loads nothing.
import type {
  JestTransformOptions,
  SerializedTransformConfig,
  TransformRequest,
} from '@provino/types'
import { hashParts, stableJson } from '../cache/fingerprint.ts'
import { createImportStore } from '../cache/import-store.ts'
import { ignoreRegExp } from '../ignore-patterns.ts'
import { createKeyContext, type Declined, isDeclined } from './key/context.ts'
import { IMPORT_SCANNER_VERSION } from './key/import-graph.ts'
import { type KeyBase, recipeKey } from './key/recipe.ts'
import { type Recognised, recognize } from './key/recognize.ts'
import { locationOf } from './load.ts'
import { makeStandIn, planTsJestStandIn, type StandIn, type StandInPlan } from './stand-in/index.ts'

/** A rule as the keyer keeps it. */
export interface KeyedRule {
  readonly index: number
  readonly rule: SerializedTransformConfig['rules'][number]
  readonly pattern: RegExp
  readonly path: string
  readonly checksMockFactories: boolean
  /** Set for a transformer the host has a recipe for; its keys are made without loading. */
  readonly recognised: Recognised | null
  /** `undefined` until first asked, and again after `forget`. */
  base: KeyBase | Declined | undefined
  /** Whether Provino runs the rule's files itself; `undefined` until planned, and after `forget`. */
  plan: StandInPlan | undefined
  /** The stand-in handed to the pipeline, made from `plan`, and the files ts-jest keeps as text. */
  standIn: { readonly standIn: StandIn; readonly asText: RegExp | null } | undefined
}

export interface Keyer {
  readonly rules: readonly KeyedRule[]
  readonly fingerprint: string
  readonly hoistedMarkers: readonly string[]
  /** The rule that takes `filename` and its real path, or `null` when none does. */
  match(filename: string): { readonly rule: KeyedRule; readonly filename: string } | null
  /** Provino's own key for a recognised transformer, or `null` when the transformer must be asked. */
  ownKey(rule: KeyedRule, request: TransformRequest): string | null
  /** What a transformer is given besides the file (Jest's CommonJS path). */
  optionsFor(rule: KeyedRule, instrument: boolean): JestTransformOptions
  standInFor(filename: string): StandIn | null
  /** Sets the environment a recognised transformer's constructor sets as it loads. */
  replayLoadEffects(): void
  /**
   * A hash of everything the keys of the setup read besides a file: the fingerprint and each
   * recognised rule's inputs (versions, configuration files, options). It changes when a Babel
   * config is edited or a transformer package is upgraded.
   */
  inputsDigest(): string
  /** The environment variables the keys read, sorted. */
  envNames(): readonly string[]
  forget(): void
}

/**
 * A digest of the values `names` have in `env`: what a worker and a service compare to know they
 * key under the same environment.
 */
export function envDigest(
  names: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return hashParts(names.map((name) => `${name}=${env[name] ?? '\0unset'}`))
}

export interface KeyerOptions {
  /** The transform cache's directory, where import lists are kept; none, nothing is kept. */
  readonly cacheDir?: string | false | undefined
}

export function createKeyer(config: SerializedTransformConfig, options: KeyerOptions = {}): Keyer {
  const ctx = createKeyContext()
  const importStore =
    typeof options.cacheDir === 'string'
      ? createImportStore(options.cacheDir, IMPORT_SCANNER_VERSION)
      : null
  const rules: KeyedRule[] = config.rules.map((rule, index) => {
    const path = locationOf(rule.transformer.module)
    return {
      index,
      rule,
      pattern: new RegExp(rule.pattern),
      path,
      checksMockFactories: rule.checksMockFactories === true,
      recognised: recognize(path, ctx),
      base: undefined,
      plan: undefined,
      standIn: undefined,
    }
  })
  const ignore = ignoreRegExp(config.ignorePatterns)
  const configString = stableJson(config.config)
  const cacheFS = new Map<string, string>()

  /**
   * Whether Provino runs a recognised ts-jest rule's files itself, decided once per rule (and again
   * after `forget`: the tsconfig may have changed). The project's choice is read from the nearest
   * package.json above its `rootDir`; one that can't be read keeps ts-jest.
   */
  function planOf(rule: KeyedRule): StandInPlan {
    if (rule.plan === undefined) {
      const { recognised } = rule
      if (recognised === null || recognised.recipe.name !== 'ts-jest') {
        rule.plan = { kind: 'keep', reason: 'not ts-jest' }
      } else {
        rule.plan = planTsJestStandIn(
          { rule: rule.rule, config: config.config, pkg: recognised.pkg },
          ctx,
        )
      }
    }
    return rule.plan
  }

  function standInPart(rule: KeyedRule): string[] {
    const plan = planOf(rule)
    return plan.kind === 'stand-in' ? ['stand-in', plan.digest] : ['hosted', plan.reason]
  }

  /**
   * The rule that takes `filename` and its real path, or `null` when none does or an ignore
   * pattern matches. Resolving the real path and testing the patterns costs a system call and a
   * scan of every rule, and `handles`, `cacheKey` and `transform` each ask about the same file.
   */
  const matches = new Map<string, { rule: KeyedRule; filename: string } | null>()
  function match(filename: string): { rule: KeyedRule; filename: string } | null {
    let found = matches.get(filename)
    if (found === undefined) {
      const real = ctx.realpath(filename)
      const rule = ignore?.test(real) === true ? undefined : rules.find((r) => r.pattern.test(real))
      found = rule === undefined ? null : { rule, filename: real }
      matches.set(filename, found)
    }
    return found
  }

  const fingerprint = hashParts([
    stableJson({
      rules: rules.map((rule) => [
        rule.pattern.source,
        rule.path,
        rule.rule.options,
        rule.checksMockFactories,
        standInPart(rule),
      ]),
      ignore: config.ignorePatterns,
      config: configString,
      hoistedMarkers: config.hoistedMarkers,
    }),
  ])

  /** What a recognised rule's keys are made from besides a file, read once until `forget`. */
  function baseOf(rule: KeyedRule): KeyBase | Declined | null {
    const { recognised } = rule
    if (recognised === null) return null
    rule.base ??= recognised.recipe.base(
      {
        rule: rule.rule,
        config: config.config,
        configString,
        modulePath: rule.path,
        pkg: recognised.pkg,
        importStore,
      },
      ctx,
    )
    return rule.base
  }

  return {
    rules,
    fingerprint,
    hoistedMarkers: config.hoistedMarkers,
    match,
    ownKey(rule, request) {
      const { recognised } = rule
      const base = baseOf(rule)
      if (recognised === null || base === null || isDeclined(base)) return null
      const key = recipeKey(recognised.recipe, base, request, ctx)
      return isDeclined(key) ? null : key
    },
    inputsDigest() {
      return hashParts([
        fingerprint,
        ...rules.map((rule) => {
          const base = baseOf(rule)
          if (base === null) return `unknown:${rule.path}`
          return isDeclined(base) ? `declined:${rule.path}` : base.digest
        }),
      ])
    },
    envNames() {
      const names = new Set<string>()
      for (const rule of rules) {
        const base = baseOf(rule)
        if (base !== null && !isDeclined(base)) for (const name of base.envNames) names.add(name)
      }
      return [...names].sort()
    },
    // Jest's CommonJS path: nothing ESM-only is offered to a transformer (jest-runtime L82-L85).
    optionsFor(rule, instrument) {
      return {
        cacheFS,
        config: config.config as unknown as JestTransformOptions['config'],
        configString,
        transformerConfig: rule.rule.options,
        instrument,
        supportsDynamicImport: false,
        supportsExportNamespaceFrom: false,
        supportsStaticESM: false,
        supportsTopLevelAwait: false,
      }
    },
    standInFor(filename) {
      const found = match(filename)
      if (found === null) return null
      const { rule } = found
      const plan = planOf(rule)
      if (plan.kind !== 'stand-in') return null
      // ts-jest-transformer.js L226-242: a hooks file is something ts-jest runs on each file.
      const hooks = ctx.env.TS_JEST_HOOKS
      if (hooks !== undefined && hooks !== '') return null
      rule.standIn ??= {
        standIn: makeStandIn(plan, ctx),
        asText: ignoreRegExp(plan.stringifyPatterns),
      }
      // ts-jest-transformer.js L170-180: a matching file is returned as a module exporting its text.
      if (rule.standIn.asText?.test(found.filename) === true) return null
      return rule.standIn.standIn
    },
    replayLoadEffects() {
      // What the transformer's constructor sets as it loads, set now so a lazy load can't be seen.
      for (const rule of rules) {
        for (const [name, value] of Object.entries(
          rule.recognised?.recipe.loadEffects?.env ?? {},
        )) {
          process.env[name] = value
        }
      }
    },
    forget() {
      ctx.forget()
      matches.clear()
      cacheFS.clear()
      for (const rule of rules) {
        rule.base = undefined
        rule.plan = undefined
        rule.standIn = undefined
      }
    },
  }
}
