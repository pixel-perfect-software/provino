import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  Extractor,
  ExtractorConfig,
  ExtractorLogLevel,
  type ExtractorMessage,
  type IConfigFile,
} from '@microsoft/api-extractor'
import { isInternalEntry } from './internal-entries.ts'
import { entriesOf } from './preset.ts'
import { SEMVER_PACKAGES, type WorkspacePackage } from './workspace.ts'

/** One entry point of a package whose API is reported. */
export interface ApiEntry {
  readonly pkg: WorkspacePackage
  /** `index`, `node`, `runtime/index`: the entry's name in `dist/`. */
  readonly name: string
  /** The declaration file API Extractor reads, absolute. */
  readonly dts: string
  /** The committed report, relative to the package: `etc/provino-node.api.md`. */
  readonly report: string
}

/** The file stem of an entry's report: the package, then the entry if it isn't the root. */
function reportStem(pkg: WorkspacePackage, name: string): string {
  const unscoped = pkg.manifest.name.replace(/^@[^/]+\//, '')
  return name === 'index'
    ? unscoped
    : `${unscoped}-${name.replaceAll('/', '-').replace(/-index$/, '')}`
}

/**
 * The entry points whose API is reported: every `exports` entry with a source file, of the
 * packages D67 promises semver for, but `provino/internal/*`: the add-ons' engine (D187), which
 * promises no semver.
 * @internal
 */
export function apiEntries(packages: readonly WorkspacePackage[]): readonly ApiEntry[] {
  return packages
    .filter((pkg) => SEMVER_PACKAGES.includes(pkg.manifest.name))
    .flatMap((pkg) =>
      entriesOf(pkg.manifest)
        .filter((entry) => !isInternalEntry(entry.subpath))
        .map((entry) => ({
          pkg,
          name: entry.name,
          dts: join(pkg.dir, 'dist', `${entry.name}.d.ts`),
          report: `etc/${reportStem(pkg, entry.name)}.api.md`,
        })),
    )
}

/** What API Extractor made of one entry point. */
export interface Extraction {
  readonly entry: ApiEntry
  /** Messages at error level: an export with no release tag, an unresolvable import. */
  readonly errors: readonly string[]
  /** Types the entry's declarations use but don't export; they are in the report (warnings). */
  readonly forgotten: readonly string[]
  /** The report API Extractor generated now (`undefined` when it failed before making one). */
  readonly report: string | undefined
}

/**
 * The API Extractor configuration for one entry point. `includeForgottenExports` puts the types
 * a declaration uses but doesn't export into the report, so a change to their shape is seen by
 * the changeset gate; `ae-forgotten-export` stays a warning.
 * @internal
 */
export function extractorConfigObject(entry: ApiEntry, workDir: string): IConfigFile {
  const stem = reportStem(entry.pkg, entry.name)
  const reportFolder = join(workDir, stem, 'report')
  return {
    projectFolder: entry.pkg.dir,
    newlineKind: 'lf',
    mainEntryPointFilePath: entry.dts,
    compiler: {
      overrideTsconfig: {
        compilerOptions: {
          module: 'nodenext',
          moduleResolution: 'nodenext',
          target: 'es2024',
          lib: ['es2024'],
          types: ['node'],
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        },
        files: [entry.dts],
      },
    },
    apiReport: {
      enabled: true,
      reportFolder,
      reportTempFolder: join(workDir, stem, 'temp'),
      reportFileName: `${stem}.api.md`,
      includeForgottenExports: true,
    },
    docModel: { enabled: false },
    dtsRollup: { enabled: false },
    tsdocMetadata: { enabled: false },
    messages: {
      compilerMessageReporting: { default: { logLevel: ExtractorLogLevel.Error } },
      extractorMessageReporting: {
        default: { logLevel: ExtractorLogLevel.Warning, addToApiReportFile: false },
        'ae-missing-release-tag': {
          logLevel: ExtractorLogLevel.Error,
          addToApiReportFile: false,
        },
        'ae-forgotten-export': { logLevel: ExtractorLogLevel.Warning, addToApiReportFile: false },
      },
      tsdocMessageReporting: { default: { logLevel: ExtractorLogLevel.None } },
    },
  }
}

/**
 * Runs API Extractor on an entry point's built declarations. `ae-missing-release-tag` is an
 * error: an export with none of `@public`, `@beta` or `@internal` fails (Track 1 §Types and public
 * API). Forgotten exports are in the report (a bundled declaration file keeps the types it
 * doesn't export). The generated report is returned, never written beside the committed one.
 * @internal
 */
export function extract(entry: ApiEntry, workDir: string): Extraction {
  if (!existsSync(entry.dts)) {
    return {
      entry,
      errors: [`${entry.dts} does not exist: build the package first`],
      forgotten: [],
      report: undefined,
    }
  }
  const stem = reportStem(entry.pkg, entry.name)
  const reportFolder = join(workDir, stem, 'report')
  mkdirSync(reportFolder, { recursive: true })
  const config = ExtractorConfig.prepare({
    configObject: extractorConfigObject(entry, workDir),
    configObjectFullPath: join(entry.pkg.dir, 'api-extractor.json'),
    packageJsonFullPath: join(entry.pkg.dir, 'package.json'),
  })
  const errors: string[] = []
  const untagged: { readonly name: string; readonly error: string }[] = []
  const forgotten = new Set<string>()
  const result = Extractor.invoke(config, {
    // `localBuild` writes the report instead of failing on a difference: the comparison with the
    // committed report is `checkReports`' job, and it needs a changeset, not just a rewrite.
    localBuild: true,
    messageCallback(message: ExtractorMessage) {
      message.handled = true
      if (message.messageId === 'ae-forgotten-export') {
        const name = /"([^"]+)"/.exec(message.text)?.[1]
        if (name !== undefined) forgotten.add(name)
      }
      if (message.logLevel === ExtractorLogLevel.Error) {
        const where =
          message.sourceFilePath === undefined
            ? ''
            : ` (${message.sourceFilePath}:${message.sourceFileLine ?? 0})`
        const error = `${message.messageId}: ${message.text}${where}`
        const name = /^"([^"]+)"/.exec(message.text)?.[1]
        if (message.messageId === 'ae-missing-release-tag' && name !== undefined) {
          untagged.push({ name, error })
        } else {
          errors.push(error)
        }
      }
    },
  })
  // A forgotten export is in the report as the declaration file has it, with the tag its source
  // gave it or none: the entry's own exports are the ones that must be tagged.
  for (const { name, error } of untagged) if (!forgotten.has(name)) errors.push(error)
  const file = join(reportFolder, `${stem}.api.md`)
  const report = existsSync(file) ? readFileSync(file, 'utf8') : undefined
  if (!result.succeeded && errors.length === 0 && untagged.length === 0) {
    errors.push('API Extractor failed')
  }
  return { entry, errors, forgotten: [...forgotten].sort(), report }
}

/** One top-level declaration of a report, and the release tag above it. */
interface ReportBlock {
  readonly tag: 'public' | 'beta' | 'alpha' | 'internal' | 'none'
  readonly text: string
}

/**
 * The declarations of an API report: its code fence, split at blank lines, each with its release
 * tag (the `// @public` comment API Extractor writes above it).
 * @internal
 */
export function reportBlocks(report: string): readonly ReportBlock[] {
  const fence = /```ts\n([\s\S]*?)\n```/.exec(report)?.[1] ?? ''
  return fence
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '')
    .map((text) => {
      const tag = /^\/\/ @(public|beta|alpha|internal)\b/m.exec(text)?.[1]
      return { tag: (tag ?? 'none') as ReportBlock['tag'], text }
    })
}

/**
 * Whether a `@public` declaration was added, removed or changed between two reports. A change to
 * a `@beta` or `@internal` one is not a change to what users can rely on. A tier change counts
 * when either side is `@public`.
 * @internal
 */
export function publicApiChanged(before: string | undefined, after: string | undefined): boolean {
  const publicTexts = (
    report: string | undefined,
    exported: boolean,
  ): ReadonlyMap<string, string> =>
    new Map(
      report === undefined
        ? []
        : reportBlocks(report)
            .filter((block) => block.tag === 'public' && isExported(block.text) === exported)
            .map((block) => [exported ? block.text : declarationName(block.text), block.text]),
    )
  const old = publicTexts(before, true)
  const now = publicTexts(after, true)
  if (old.size !== now.size || [...now.keys()].some((text) => !old.has(text))) return true
  // A `@public` type the entry uses but doesn't export (a forgotten export) counts only when its
  // shape changed: one that first appears is the report becoming complete, not a change.
  const oldHidden = publicTexts(before, false)
  return [...publicTexts(after, false)].some(
    ([name, text]) => oldHidden.has(name) && oldHidden.get(name) !== text,
  )
}

/** Whether a report block declares something the entry exports. */
function isExported(text: string): boolean {
  return /^export\b/m.test(text.replace(/^\s*\/\/.*$/gm, '').trim())
}

/** The name a report block declares (`interface Foo` gives `Foo`), or the text when unreadable. */
function declarationName(text: string): string {
  return (
    /^(?:declare )?(?:abstract )?(?:interface|type|class|enum|function|const|namespace)\s+([\w$]+)/m.exec(
      text.replace(/^\s*\/\/.*$/gm, '').trim(),
    )?.[1] ?? text
  )
}

/**
 * The committed report of an entry (`etc/` in its package), or `undefined` when none is committed
 * yet.
 * @internal
 */
export function readCommittedReport(entry: ApiEntry): string | undefined {
  const path = join(entry.pkg.dir, entry.report)
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

/** An entry's report as API Extractor generates it now, beside the one on disk. */
export interface ReportState {
  readonly entry: ApiEntry
  readonly current: string
  /** `undefined` when no report is committed yet. */
  readonly committed: string | undefined
}

/**
 * The state of each entry's report, reading each committed report once. An extraction that made
 * no report is left out.
 * @internal
 */
export function reportStates(extractions: readonly Extraction[]): readonly ReportState[] {
  return extractions.flatMap(({ entry, report }) =>
    report === undefined ? [] : [{ entry, current: report, committed: readCommittedReport(entry) }],
  )
}

/**
 * Writes each state's generated report over the committed one.
 * @internal
 */
export function writeReports(states: readonly ReportState[]): void {
  for (const { entry, current } of states) {
    const path = join(entry.pkg.dir, entry.report)
    mkdirSync(join(entry.pkg.dir, 'etc'), { recursive: true })
    writeFileSync(path, current)
  }
}
