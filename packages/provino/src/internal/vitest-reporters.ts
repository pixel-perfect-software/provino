// `provino vitest`'s own Vitest reporters (B25g, T11.16): Vitest 5.0.5's `junit` and
// `github-actions` from `@provino/dialect-vitest/results`, and custom reporter modules and
// instances hosted over Vitest's `Reporter` API. Imported by `vitest-command.ts` only when a run
// names one, as `jest-reporters.ts` is for `provino jest` (D115, `speed`). Everything here runs in
// the coordinator; nothing crosses to a worker.

import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  createVitestGitHubActions,
  createVitestJUnit,
  createVitestReporterHost,
  type VitestGitHubActionsOptions,
  type VitestJUnitOptions,
  type VitestReporter,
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
  readonly roots: readonly string[]
  readonly root: string
  /** The resolved root `test` config with `root`: a custom reporter's `vitest.config`. */
  readonly config: Rec
  /** `outputFile` from the command line or the config: a path, or one per reporter name. */
  readonly outputFile: unknown
  readonly stdout: TextSink
  readonly stderr: NodeJS.WritableStream
  readonly env: Readonly<Record<string, string | undefined>>
}

/** `getOutputFile(config, name)` (utils/config-helpers.ts L7-L20). */
function outputFileOf(outputFile: unknown, name: string): string | undefined {
  if (typeof outputFile === 'string') return outputFile
  if (typeof outputFile === 'object' && outputFile !== null) {
    const own = (outputFile as Rec)[name]
    return typeof own === 'string' ? own : undefined
  }
  return undefined
}

/**
 * The run's leading reporters for each entry, in the order named: the custom ones share one host,
 * placed where the first of them was named.
 * @internal
 */
export async function setUpVitestReporters(
  entries: readonly VitestReporterEntry[],
  context: VitestReportersContext,
): Promise<Reporter[]> {
  const out: Reporter[] = []
  const hosted: VitestReporter[] = []
  let hostIndex: number | undefined
  for (const entry of entries) {
    if (entry.kind === 'junit') out.push(junitReporter(entry.options, context))
    else if (entry.kind === 'github-actions') {
      out.push(
        createVitestGitHubActions(
          {
            roots: context.roots,
            ...(typeof context.config.name === 'string' ? { name: context.config.name } : {}),
            log: async (text) => {
              await context.stdout.write(`${text}\n`)
            },
            warn: (text) => {
              context.stderr.write(text)
            },
            env: context.env,
          },
          entry.options as VitestGitHubActionsOptions,
        ),
      )
    } else if (entry.kind === 'instance') {
      hostIndex ??= out.length
      hosted.push(entry.reporter)
    } else {
      hostIndex ??= out.length
      hosted.push(await loadReporterModule(entry.specifier, entry.options, context.root))
    }
  }
  if (hostIndex !== undefined) {
    out.splice(
      hostIndex,
      0,
      createVitestReporterHost({
        reporters: hosted,
        roots: context.roots,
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

/**
 * Vitest's junit reporter, writing where `JUnitReporter.onInit` decides (junit.ts L250-L280): its
 * own `outputFile`, else `outputFile.junit` (or a plain `outputFile`), else stdout under `stdout`,
 * else `<root>/.vitest/junit/output.xml`; a file is followed by Vitest's line on stdout.
 */
function junitReporter(options: Rec, context: VitestReportersContext): Reporter {
  const own = typeof options.outputFile === 'string' ? options.outputFile : undefined
  const outputFile = own ?? outputFileOf(context.outputFile, 'junit')
  const reportFile =
    outputFile !== undefined
      ? resolve(context.root, outputFile)
      : options.stdout === true
        ? undefined
        : join(context.root, '.vitest', 'junit', 'output.xml')
  const junit = createVitestJUnit(
    { roots: context.roots, root: context.root },
    options as VitestJUnitOptions,
  )
  return {
    ...junit.reporter,
    'run:end': async (summary) => {
      await junit.reporter['run:end']?.(summary)
      const xml = junit.xml()
      if (reportFile === undefined) {
        await context.stdout.write(xml)
        return
      }
      await mkdir(dirname(reportFile), { recursive: true })
      await writeFile(reportFile, xml, 'utf-8')
      await context.stdout.write(`JUNIT report written to ${reportFile}\n`)
    },
  }
}

/**
 * A custom reporter module: a path from the root or a package name, its default export a class
 * constructed with the options (`loadCustomReporterModule`, reporters/utils.ts L15-L36).
 */
async function loadReporterModule(
  specifier: string,
  options: Rec,
  root: string,
): Promise<VitestReporter> {
  let path: string
  try {
    path =
      specifier.startsWith('.') || isAbsolute(specifier)
        ? resolve(root, specifier)
        : createRequire(join(root, 'package.json')).resolve(specifier)
  } catch (cause) {
    throw new Error(`Failed to load custom Reporter from ${specifier}`, { cause })
  }
  let loaded: { readonly default?: unknown }
  try {
    loaded = (await import(pathToFileURL(path).href)) as { readonly default?: unknown }
  } catch (cause) {
    throw new Error(`Failed to load custom Reporter from ${path}`, { cause })
  }
  const Reporter = loaded.default
  if (Reporter === null || Reporter === undefined) {
    // reporters/utils.ts L31-L33: Vitest's own text.
    throw new Error(`Custom reporter loaded from ${path} was not the default export`)
  }
  if (typeof Reporter !== 'function') {
    throw new Error(`Custom reporter loaded from ${path} was not the default export`)
  }
  return new (Reporter as new (options: Rec) => VitestReporter)(options)
}
