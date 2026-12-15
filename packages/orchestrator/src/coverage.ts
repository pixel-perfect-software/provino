// T8.10, the coordinator's end of a coverage run: what the workers sent, merged; the files no test
// loaded, added with their initial coverage (Jest's CoverageReporter `_addUntestedFiles`); the
// whole map moved back to the sources (`_getCoverageResult`). Under V8 (T8.12) the takes and the
// files no test loaded are converted to Istanbul data instead, by the first project's
// `coverage.v8Conversion`. The reports and thresholds read the result (`RunSummary.coverage`).
// Everything here loads only when a project collects coverage.
import type { ResolvedProject } from '@provino/config'
import {
  createCoverageFilter,
  loadCoverageReporting,
  loadInstrumenter,
} from '@provino/coverage/node'
import { serializeError } from '@provino/rpc'
import type {
  CoverageSummary,
  CoverageThresholdGroup,
  IstanbulFileCoverageData,
  RawCoverage,
  SerializedProjectConfig,
  V8ScriptCoverage,
} from '@provino/types'
import type { RawCoverageStore } from './coverage-store.ts'
import { crawlFiles } from './discover-rules.ts'
import type { TransformClientFor } from './util.ts'

/**
 * What a run with coverage tells its caller about the files no test loaded.
 * @public
 */
export interface RunCoverageHooks {
  /**
   * Called before the first file no test loaded is covered, and after the last: a terminal gets a
   * notice meanwhile (Jest's `Running coverage on untested files...`). Not called when no file
   * matches the include globs.
   */
  readonly onUntested?: { readonly start: () => void; readonly end: () => void }
  /**
   * Called with each take a worker sends, as it arrives, decoded as the run's store holds it (a V8
   * module's code only in the first take that had it): what a run that is one shard of
   * several keeps, so the shards' takes can be finished together (`finishCoverage`). A V8 run's
   * shards merge only this way, as Jest's per-file results do (`mergeProcessCovs`): V8 leaves out
   * a block whose count is its parent's, so two shards' converted maps have different branches.
   */
  readonly onTake?: (raw: RawCoverage) => void
  /**
   * Keep the takes and finish nothing: the run reports no coverage (`RunSummary.coverage` is
   * absent, no threshold is checked, no untested file is covered). What a shard that writes a blob
   * does, as `--merge-reports` finishes the coverage of every shard together.
   */
  readonly rawOnly?: boolean
  /**
   * The thresholds to check the run's coverage against (T8.11), in config order. The failures,
   * worded by the first project's policy (`coverage.thresholdMessages`), are
   * `CoverageSummary.thresholdFailures`, and any of them fails the run.
   */
  readonly thresholds?: readonly CoverageThresholdGroup[]
  /** What a relative threshold group is resolved against. Defaults to the process's directory. */
  readonly thresholdsCwd?: string
  /**
   * Whether a run that found no test file still reports its coverage, over an empty map, and
   * checks the thresholds (Jest's `--passWithNoTests`: its scheduler runs on an empty list, where
   * without the flag it prints `No tests found` and exits first). Defaults to no.
   */
  readonly reportEmptyRun?: boolean
  /**
   * Only these files count, besides the ones the include globs force (Jest's `-o`: `changedFiles`
   * and `sourcesRelatedToTestsInChangedFiles` of `shouldInstrument`). A watch session's workers
   * are warm and booted with no such restriction, so each run's own is applied here, after the
   * workers' takes are merged: a file the restriction leaves out is dropped from the map, and is not
   * covered as one no test loaded. Absolute paths.
   */
  readonly scope?: {
    readonly changedFiles: readonly string[]
    readonly sourcesRelatedToTestsInChangedFiles: readonly string[]
  }
  /**
   * Leave out the files no test loaded: the report and the thresholds cover only the files this
   * run's tests loaded (a watch rerun of the files a change reached). Defaults to no.
   */
  readonly skipUntested?: boolean
}

/** A project of the run, with the parts of its worker config coverage reads (seeded or not). */
type CoveredProject = Omit<ResolvedProject, 'config'> & {
  readonly config: Pick<SerializedProjectConfig, 'coverage' | 'loader'>
}

/**
 * The files of `project` that its include globs name and its filter counts: the candidates for
 * coverage of a file no test loaded. Jest's `hasteFS.matchFilesWithGlob(collectCoverageFrom,
 * rootDir)` over its project's crawl, then `shouldInstrument`.
 */
async function untestedCandidates(
  project: CoveredProject,
  counted: (path: string) => boolean,
): Promise<readonly string[]> {
  const coverage = project.config.coverage
  if (coverage === undefined || coverage.include.length === 0) return []
  if (!project.policy.coverage.includeUntestedByDefault) return []
  const { discovery } = project
  const files = await crawlFiles(
    discovery ?? {
      roots: [project.rootDir],
      extensions: project.config.loader.extensions.map((extension) => extension.replace(/^\./, '')),
      crawlIgnorePatterns: [],
    },
  )
  return files.filter((path) => counted(path)).sort()
}

/** A project's coverage filter (`all`), and the same under the run's scope (`scoped`). */
interface ProjectFilters {
  readonly all: (path: string) => boolean
  readonly scoped: (path: string) => boolean
}

/** Each project's filters, made once for the run; none for a project that collects nothing. */
function filtersOf(
  project: CoveredProject,
  scope: RunCoverageHooks['scope'],
): ProjectFilters | undefined {
  const coverage = project.config.coverage
  if (coverage === undefined) return undefined
  const all = createCoverageFilter(coverage)
  return {
    all,
    scoped: scope === undefined ? all : createCoverageFilter({ ...coverage, ...scope }),
  }
}

/**
 * What `finishCoverage` takes besides the takes and the hooks.
 * @internal
 */
export interface FinishCoverageContext {
  /** The project whose provider and reports the run uses; default the first of `projects`. */
  readonly first?: CoveredProject | undefined
  /** The coordinator-side loaders' transform clients, for the files no test loaded. */
  readonly transformClientFor?: TransformClientFor | undefined
}

/**
 * Merges what the workers sent, adds the files no test loaded, remaps, and sums the run's coverage.
 * `projects` are the projects that ran a file, in the run's order: a file two of them name is
 * covered for the first. `first` is the run's first project, whose policy words the threshold
 * failures: it is `projects[0]` unless no project had a file (an empty run still checks its
 * thresholds, as Jest's CoverageReporter does over an empty map).
 * @public
 */
export async function finishCoverage(
  store: Pick<RawCoverageStore, 'entries'>,
  projects: readonly CoveredProject[],
  options: RunCoverageHooks = {},
  { first = projects[0], transformClientFor }: FinishCoverageContext = {},
): Promise<CoverageSummary> {
  const reporting = await loadCoverageReporting()
  const aggregate = reporting.createCoverageAggregate()
  for (const raw of store.entries) aggregate.add(raw)

  // The provider is the run's (Jest's is a global option): every project has the same one, and
  // an empty run (no project had a file) takes it from the run's first project.
  const v8 = first?.config.coverage?.provider === 'v8'
  const emptyV8: V8ScriptCoverage[] = []
  const untestedFailures: { path: string; error: ReturnType<typeof serializeError> }[] = []
  const { scope } = options
  const filters = projects.map((project) => filtersOf(project, scope))
  const candidates = await Promise.all(
    projects.map((project, index) => {
      const own = filters[index]
      return own === undefined || options.skipUntested === true
        ? []
        : untestedCandidates(project, own.scoped)
    }),
  )
  const total = candidates.reduce((sum, list) => sum + list.length, 0)
  if (total > 0) {
    options.onUntested?.start()
    try {
      const seen = new Set<string>()
      for (const [index, project] of projects.entries()) {
        const paths = (candidates[index] ?? []).filter((path) => {
          if (seen.has(path) || aggregate.has(path)) return false
          seen.add(path)
          return true
        })
        if (paths.length === 0) continue
        if (v8) {
          // Jest's `generateEmptyCoverage` under the v8 provider: no transform, the file's size.
          for (const path of paths) {
            try {
              emptyV8.push(reporting.emptyV8Coverage(path))
            } catch (error) {
              untestedFailures.push({ path, error: serializeError(error) })
            }
          }
          continue
        }
        const own = filters[index]
        if (own !== undefined) {
          await coverUntested(
            transformClientFor,
            project,
            own.all,
            paths,
            aggregate.addUntested,
            untestedFailures,
          )
        }
      }
    } finally {
      options.onUntested?.end()
    }
  }

  const remapped =
    v8 && first !== undefined
      ? await reporting.convertV8Coverage(aggregate.v8, emptyV8, {
          conversion: first.policy.coverage.v8Conversion,
          hashbang: first.policy.coverage.v8Hashbang,
        })
      : await reporting.remapCoverage(aggregate.map)
  let sources = remapped.sources
  if (scope !== undefined) {
    // What the scope alone leaves out: a path some project counts without it, and none with it.
    const kept = filters.filter((own) => own !== undefined)
    const keeps = (path: string): boolean =>
      !kept.some((own) => own.all(path)) || kept.some((own) => own.scoped(path))
    remapped.map.filter(keeps)
    sources = Object.fromEntries(Object.entries(sources).filter(([path]) => keeps(path)))
  }
  // Each file's plain data (a `CoverageMap`'s own `toJSON` keeps its `FileCoverage` objects).
  const map = Object.fromEntries(
    remapped.map
      .files()
      .map((path) => [
        path,
        remapped.map.fileCoverageFor(path).toJSON() as unknown as IstanbulFileCoverageData,
      ]),
  )
  const policy = first?.policy.coverage
  const thresholdFailures =
    policy === undefined || options.thresholds === undefined
      ? []
      : reporting.checkThresholds(remapped.map, options.thresholds, policy, {
          cwd: options.thresholdsCwd ?? process.cwd(),
        })
  return {
    totals: reporting.coverageTotals(remapped.map),
    thresholdFailures,
    map,
    ...(Object.keys(sources).length === 0 ? {} : { sources }),
    ...(untestedFailures.length === 0 ? {} : { untestedFailures }),
  }
}

/**
 * Each of `paths` through `project`'s transform with the instrumenter (the coordinator's own loader,
 * as a worker would load it), its initial coverage added. A file that fails is a failure of its
 * own, as Jest prints one and goes on.
 */
async function coverUntested(
  transformClientFor: TransformClientFor | undefined,
  project: CoveredProject,
  counted: (path: string) => boolean,
  paths: readonly string[],
  add: (data: IstanbulFileCoverageData) => void,
  failures: { path: string; error: ReturnType<typeof serializeError> }[],
): Promise<void> {
  const coverage = project.config.coverage
  if (coverage === undefined) return
  const [{ createCoordinatorLoader }, { istanbulInstrumenter, readInitialCoverage }] =
    await Promise.all([import('@provino/loader'), loadInstrumenter()])
  // Node 22.15 (CI's floor) parses no `using`: the loader is disposed by hand.
  const loader = await createCoordinatorLoader(
    project.rootDir,
    project.config.loader,
    project.policy.module,
    {
      coverage: {
        instrumenter: istanbulInstrumenter({
          coverageVariable: project.policy.coverage.istanbulVariable,
        }),
        shouldInstrument: counted,
      },
      transformClient: transformClientFor?.(project.config.loader),
    },
  )
  try {
    for (const path of paths) {
      try {
        const { code } = loader.transformForCoverage(path)
        const initial = readInitialCoverage(code)
        // `istanbul ignore file`: no coverage, as `generateEmptyCoverage` returns none.
        if (initial !== null) add(initial.coverageData)
      } catch (error) {
        failures.push({ path, error: serializeError(error) })
      }
    }
  } finally {
    loader[Symbol.dispose]()
  }
}
