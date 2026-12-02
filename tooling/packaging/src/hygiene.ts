import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  apiEntries,
  type Extraction,
  extract,
  publicApiChanged as publicChange,
  type ReportState,
  reportStates,
  writeReports,
} from './api-reports.ts'
import {
  changesetsSince,
  checkChangesetFixed,
  checkChangesetIgnore,
  missingChangesets,
  readChangesetConfig,
} from './changesets.ts'
import { fileAt, resolveBase } from './git.ts'
import { installScriptProblems } from './install-scripts.ts'
import { ADD_ONS, isAddOn } from './internal-entries.ts'
import { runKnip } from './knip.ts'
import { lintPackAsync } from './lint-pack.ts'
import { packPackageAsync } from './pack.ts'
import { NOTICES_FILE, noticesCoverageProblems, packContentProblems } from './pack-contents.ts'
import { runtimeDependencyNames } from './package-json.ts'
import { CONCURRENCY, mapPool } from './pool.ts'
import { lintReleaseWorkflow } from './release-lint.ts'
import {
  publicPackages,
  readWorkspacePackages,
  SEMVER_PACKAGES,
  type WorkspacePackage,
} from './workspace.ts'

/** A check of `pnpm hygiene`: the keys of `RUNNERS`, below. */
export type Section =
  | 'install-scripts'
  | 'changeset-config'
  | 'umbrella-deps'
  | 'release'
  | 'packs'
  | 'knip'
  | 'api'

/** What one section found. Empty `problems` means it passed. */
export interface SectionResult {
  readonly section: Section
  readonly problems: readonly string[]
  /** Facts worth printing that aren't failures: counts, what was skipped. */
  readonly notes: readonly string[]
}

/** What `pnpm hygiene` takes. */
export interface HygieneOptions {
  readonly root: string
  /** The ref the branch will merge into; `@public` changes are measured against it. */
  readonly base: string
  /** Rewrite the committed API reports instead of failing on a difference. */
  readonly updateApi: boolean
  readonly only?: readonly Section[]
}

/** The release workflow (B21h): the `release` section lints it. */
export const RELEASE_WORKFLOW = '.github/workflows/release.yml'

/**
 * The `@provino/*` packages `provino` inlines: the ones it lists as workspace dev dependencies and,
 * closed over their runtime dependencies, the ones those need. An add-on (D187: a package that
 * names `provino` as a peer) is not inlined: it is a dev dependency for `provino`'s own tests.
 * @internal
 */
export function inlinedPackages(
  packages: readonly WorkspacePackage[],
): readonly WorkspacePackage[] {
  const byName = new Map(packages.map((pkg) => [pkg.manifest.name, pkg]))
  const inlined = new Map<string, WorkspacePackage>()
  const queue = Object.keys(byName.get('provino')?.manifest.devDependencies ?? {}).filter((name) =>
    name.startsWith('@provino/'),
  )
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    const pkg = byName.get(name)
    if (pkg === undefined || inlined.has(name) || isAddOn(pkg.manifest)) continue
    inlined.set(name, pkg)
    for (const dependency of runtimeDependencyNames(pkg.manifest)) {
      if (dependency.startsWith('@provino/')) queue.push(dependency)
    }
  }
  return [...inlined.values()]
}

/**
 * `provino` inlines every package `inlinedPackages` names, so the third-party packages they need
 * at run time must be `provino`'s own dependencies: a package missing there installs, then fails
 * to import. The reverse also fails: a dependency nothing inlined needs is dead weight on every
 * install.
 * @internal
 */
export function umbrellaDependencyProblems(
  packages: readonly WorkspacePackage[],
): readonly string[] {
  const umbrella = packages.find((pkg) => pkg.manifest.name === 'provino')
  if (umbrella === undefined) return ['the `provino` package is missing']
  const needed = new Set(
    inlinedPackages(packages)
      .flatMap((pkg) => runtimeDependencyNames(pkg.manifest))
      .filter((name) => !name.startsWith('@provino/')),
  )
  const declared = new Set(runtimeDependencyNames(umbrella.manifest))
  return [
    ...addOnProblems(packages, umbrella),
    ...[...needed]
      .filter((name) => !declared.has(name))
      .map((name) => `provino inlines packages that need ${name}, but does not list it`),
    ...[...declared]
      .filter((name) => !needed.has(name))
      .map((name) => `provino lists ${name}, but no package it inlines needs it`),
  ]
}

/**
 * The add-ons' side of the split (D187): each of `ADD_ONS` is a package that names `provino` as its
 * peer, at `workspace:*` (one version: the engine's internal entries promise no semver), and has
 * no `@provino/*` package among its runtime dependencies (its build reaches the engine through
 * `provino/internal/*`, so a dependency would install a second copy); a package that names the
 * peer is one of them; and `provino` lists none of them at run time (an add-on is installed
 * beside it, never by it).
 * @internal
 */
export function addOnProblems(
  packages: readonly WorkspacePackage[],
  umbrella: WorkspacePackage,
): readonly string[] {
  const problems: string[] = []
  for (const pkg of packages) {
    const { name } = pkg.manifest
    if (isAddOn(pkg.manifest) && !ADD_ONS.includes(name)) {
      problems.push(`${name} names provino as a peer but is not an add-on (ADD_ONS)`)
    }
  }
  for (const name of ADD_ONS) {
    const pkg = packages.find((candidate) => candidate.manifest.name === name)
    if (pkg === undefined) continue
    const peer = pkg.manifest.peerDependencies.provino
    if (peer !== 'workspace:*') {
      problems.push(`${name} must name provino as a peer at workspace:* (got ${peer ?? 'none'})`)
    }
    for (const dependency of [
      ...Object.keys(pkg.manifest.dependencies),
      ...Object.keys(pkg.manifest.optionalDependencies),
    ]) {
      if (dependency.startsWith('@provino/') || dependency === 'provino') {
        problems.push(
          `${name} depends on ${dependency} at run time: its engine comes from its provino peer`,
        )
      }
    }
    if (runtimeDependencyNames(umbrella.manifest).includes(name)) {
      problems.push(`provino lists the add-on ${name} at run time: it is installed beside provino`)
    }
  }
  return problems
}

/** What a section found, before it is named. */
interface SectionParts {
  readonly problems: readonly string[]
  readonly notes: readonly string[]
}

/** What every section is given: the options, the workspace (read once) and a scratch directory. */
interface SectionContext {
  readonly options: HygieneOptions
  readonly packages: readonly WorkspacePackage[]
  readonly workDir: string
}

type SectionRunner = (context: SectionContext) => SectionParts | Promise<SectionParts>

/** Lets the event loop run: the in-process API Extractor yields between entries so children progress. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/**
 * The checks, by section. The order is the order they are reported in, and the order they start
 * in: `packs` and `knip` wait on child processes, so they start before `api`, which works in this
 * process, and the three overlap.
 */
const RUNNERS: Readonly<Record<Section, SectionRunner>> = {
  'install-scripts': ({ packages }) => ({
    problems: installScriptProblems(packages),
    notes: [`${packages.length} package.json files checked`],
  }),
  'changeset-config': ({ options, packages }) => {
    const config = readChangesetConfig(options.root)
    return {
      problems: [
        ...checkChangesetIgnore(config.ignore, packages),
        ...checkChangesetFixed(config.fixed, packages),
      ],
      notes: [],
    }
  },
  'umbrella-deps': ({ packages }) => ({
    problems: umbrellaDependencyProblems(packages),
    notes: [],
  }),
  release: ({ options }) => {
    const path = join(options.root, RELEASE_WORKFLOW)
    if (!existsSync(path)) {
      return {
        problems: [`${RELEASE_WORKFLOW} does not exist: Provino's release path is there`],
        notes: [],
      }
    }
    return {
      problems: lintReleaseWorkflow(readFileSync(path, 'utf8')).map(
        (problem) => `${RELEASE_WORKFLOW}: ${problem}`,
      ),
      notes: [],
    }
  },
  // Pack, then publint and attw, one package at a time per lane, a few lanes at once. The results
  // come back in package order, so the report reads the same as when they ran one after another.
  packs: async ({ options, workDir }) => {
    const found = await mapPool(publicPackages(options.root), CONCURRENCY, async (pkg) => {
      const packed = await packPackageAsync(pkg, join(workDir, 'packs'))
      return {
        lint: await lintPackAsync(packed, options.root),
        contents: packContentProblems(pkg, packed, options.root),
      }
    })
    return {
      problems: [
        ...found
          .flatMap(({ lint }) => lint)
          .map((problem) => `${problem.tool} failed on ${problem.name}:\n${problem.output.trim()}`),
        ...found.flatMap(({ contents }) => contents),
        ...noticesCoverageProblems(options.root),
      ],
      notes: [
        `${found.length} packs checked with publint and attw (--profile esm-only), and for README.md, LICENSE and ${NOTICES_FILE}`,
      ],
    }
  },
  knip: async ({ options }) => {
    const result = await runKnip(options.root)
    return {
      problems: result.ok ? [] : [`knip found problems:\n${result.output.trim()}`],
      notes: [],
    }
  },
  api: async ({ options, packages, workDir }) => {
    const problems: string[] = []
    const notes: string[] = []
    const extractions: Extraction[] = []
    for (const entry of apiEntries(packages)) {
      extractions.push(extract(entry, join(workDir, 'api')))
      await turn()
    }
    for (const { entry, errors } of extractions) {
      for (const error of errors) {
        problems.push(`${entry.pkg.manifest.name} (${entry.name}): ${error}`)
      }
    }
    const usable = extractions.filter((extraction) => extraction.errors.length === 0)
    const states = reportStates(usable)
    const differences = states.filter((state) => state.committed !== state.current)
    if (options.updateApi) {
      writeReports(differences)
      notes.push(`${differences.length} API reports rewritten`)
    } else {
      for (const { entry } of differences) {
        problems.push(
          `${entry.pkg.rel}/${entry.report} is out of date: run \`pnpm hygiene:update-api\` and commit it`,
        )
      }
    }
    problems.push(...publicChangeProblems(options, states))
    notes.push(`${extractions.length} API reports for ${SEMVER_PACKAGES.length} packages`)
    for (const { entry, forgotten } of extractions) {
      if (forgotten.length > 0) {
        notes.push(
          `${entry.pkg.manifest.name} (${entry.name}) forgotten exports in its report: ${forgotten.join(', ')}`,
        )
      }
    }
    return { problems, notes }
  },
}

/** The checks `pnpm hygiene` runs, in the order they are reported. */
export const SECTIONS: readonly Section[] = Object.keys(RUNNERS) as Section[]

/**
 * A `@public` signature changed since the base, with no changeset added since it naming the
 * package. The changed signature is the difference between the report at `base` and the one that
 * will be committed: the one just generated under --update-api, else the one on disk (a stale one
 * is its own problem, reported by the caller).
 */
function publicChangeProblems(
  options: HygieneOptions,
  states: readonly ReportState[],
): readonly string[] {
  const base = resolveBase(options.root, options.base)
  const changed = new Map<string, string[]>()
  for (const { entry, current, committed } of states) {
    const before = fileAt(options.root, base, `${entry.pkg.rel}/${entry.report}`)
    if (publicChange(before, options.updateApi ? current : committed)) {
      const name = entry.pkg.manifest.name
      changed.set(name, [...(changed.get(name) ?? []), entry.report])
    }
  }
  return missingChangesets(changed, changesetsSince(options.root, base))
}
/**
 * Runs the sections together and returns what each found, in section order. A section that
 * throws is a failure of that section, not of the run: every section reports.
 * @internal
 */
export async function hygiene(options: HygieneOptions): Promise<readonly SectionResult[]> {
  const workDir = mkdtempSync(join(tmpdir(), 'provino-hygiene-'))
  try {
    const context: SectionContext = {
      options,
      packages: readWorkspacePackages(options.root),
      workDir,
    }
    const selected = SECTIONS.filter((section) => options.only?.includes(section) ?? true)
    return await Promise.all(
      selected.map(async (section): Promise<SectionResult> => {
        try {
          return { section, ...(await RUNNERS[section](context)) }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return { section, problems: [`could not run: ${message}`], notes: [] }
        }
      }),
    )
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}
