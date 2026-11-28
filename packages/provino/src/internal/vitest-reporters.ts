// `provino vitest`'s own Vitest reporters (B25g, T11.16): Vitest 5.0.5's `junit` and
// `github-actions` from `@provino/dialect-vitest/results`, and custom reporter modules and
// instances hosted over Vitest's `Reporter` API. Imported by `vitest-command.ts` only when a run
// names one (or GitHub Actions adds `github-actions`), as `jest-reporters.ts` is for `provino jest`
// (D115, `speed`). Everything here runs in the coordinator; nothing crosses to a worker.

import {
  createVitestGitHubActions,
  createVitestJUnit,
  createVitestReporterHost,
  createVitestRunFold,
  loadVitestReporter,
  type VitestGitHubActionsOptions,
  type VitestHostedProject,
  type VitestJUnitOptions,
  type VitestReporter,
  vitestReportFile,
} from '@provino/dialect-vitest/results'
import type { TextSink } from '@provino/reporters'
import type { Reporter } from '@provino/types'

type Rec = Readonly<Record<string, unknown>>

/**
 * One of Vitest's own reporters a run names.
 * @internal
 */
export type VitestReporterEntry =
  | { readonly kind: 'junit'; readonly options: Rec }
  | { readonly kind: 'github-actions'; readonly options: Rec }
  | { readonly kind: 'module'; readonly specifier: string; readonly options: Rec }
  | { readonly kind: 'instance'; readonly reporter: Rec }

/**
 * What the reporters need of the run.
 * @internal
 */
export interface VitestReportersContext {
  /** The run's projects, in the order of a file's `projectIndex`. */
  readonly projects: readonly VitestHostedProject[]
  readonly root: string
  /** The resolved root `test` config with `root`: a custom reporter's `vitest.config`. */
  readonly config: Rec
  /** `outputFile` from the command line or the config: a path, or one per reporter name. */
  readonly outputFile: unknown
  readonly stdout: TextSink
  readonly stderr: NodeJS.WritableStream
  readonly env: Readonly<Record<string, string | undefined>>
}

/**
 * The run's leading reporters for each entry, in the order named: junit and github-actions read
 * one fold of the run, registered before them; the custom ones share one host, placed where the
 * first of them was named. A module that fails to load throws `VITEST_REPORTER_LOAD`.
 * @internal
 */
export async function setUpVitestReporters(
  entries: readonly VitestReporterEntry[],
  context: VitestReportersContext,
): Promise<Reporter[]> {
  const roots = context.projects.map((project) => project.root)
  const logs = entries.some(
    (entry) => entry.kind === 'junit' && entry.options.includeConsoleOutput !== false,
  )
  const shared = entries.some((entry) => entry.kind === 'junit' || entry.kind === 'github-actions')
    ? createVitestRunFold(roots, { logs })
    : undefined
  const log = async (text: string): Promise<void> => {
    await context.stdout.write(`${text}\n`)
  }
  const out: Reporter[] = shared === undefined ? [] : [shared.reporter]
  const hosted: VitestReporter[] = []
  let hostIndex: number | undefined
  for (const entry of entries) {
    if (entry.kind === 'junit') {
      const options = entry.options as VitestJUnitOptions
      const report = vitestReportFile({
        root: context.root,
        name: 'junit',
        extension: 'xml',
        own: options.outputFile,
        outputFile: context.outputFile,
        stdout: options.stdout === true,
        log,
      })
      out.push(
        createVitestJUnit(
          { roots, root: context.root, write: report.write, ...(shared ? { fold: shared } : {}) },
          options,
        ),
      )
    } else if (entry.kind === 'github-actions') {
      out.push(
        createVitestGitHubActions(
          {
            roots,
            root: context.root,
            ...(shared ? { fold: shared } : {}),
            ...(typeof context.config.name === 'string' ? { name: context.config.name } : {}),
            log,
            warn: (text) => {
              context.stderr.write(text)
            },
            env: context.env,
          },
          entry.options as VitestGitHubActionsOptions,
        ),
      )
    } else {
      hostIndex ??= out.length
      hosted.push(
        entry.kind === 'instance'
          ? entry.reporter
          : await loadVitestReporter(entry.specifier, entry.options, context.root),
      )
    }
  }
  if (hostIndex !== undefined) {
    out.splice(
      hostIndex,
      0,
      createVitestReporterHost({
        reporters: hosted,
        projects: context.projects,
        config: context.config,
        log: (text) => {
          void context.stdout.write(text)
        },
        error: (text) => {
          context.stderr.write(text)
        },
      }),
    )
  }
  return out
}
