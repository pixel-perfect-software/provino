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
 * packages D234 promises semver for (`SEMVER_PACKAGES`: `provino` and `@provino/dialect-jest`'s
 * root), but every `internal/*` entry: the add-ons' engine in `provino` (D187) and
 * `@provino/dialect-jest`'s own `internal/*` subpaths, which promise no semver.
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
 * Runs API Extractor on an entry point's built declarations. `ae-missing-release-tag` is an
 * error: an export with none of `@public`, `@beta` or `@internal` fails (Track 1 §Types and public
 * API). The generated report is returned, never written beside the committed one.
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
  const reportFileName = `${stem}.api.md`
  const configObject = {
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
      reportFolder: join(workDir, stem, 'report'),
      reportTempFolder: join(workDir, stem, 'temp'),
      reportFileName,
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
      },
      tsdocMessageReporting: { default: { logLevel: ExtractorLogLevel.None } },
    },
  } as const satisfies IConfigFile
  const prepare = (object: IConfigFile): ExtractorConfig =>
    ExtractorConfig.prepare({
      configObject: object,
      configObjectFullPath: join(entry.pkg.dir, 'api-extractor.json'),
      packageJsonFullPath: join(entry.pkg.dir, 'package.json'),
    })
  const config = prepare(configObject)
  // API Extractor writes no report into a folder that doesn't exist.
  mkdirSync(config.reportFolder, { recursive: true })
  const errors: ExtractorMessage[] = []
  const forgotten = new Set<string>()
  const result = Extractor.invoke(config, {
    // `localBuild` writes the report instead of failing on a difference: the comparison with the
    // committed report is `checkReports`' job, and it needs a changeset, not just a rewrite.
    localBuild: true,
    messageCallback(message: ExtractorMessage) {
      message.handled = true
      if (message.messageId === 'ae-forgotten-export') {
        const name = quotedName(message.text)
        if (name !== undefined) forgotten.add(name)
      }
      if (message.logLevel === ExtractorLogLevel.Error) errors.push(message)
    },
  })
  // API Extractor raises `ae-missing-release-tag` for a forgotten type only because forgotten
  // exports are included; a second pass without them, on the same program, names the untagged
  // exports alone, so an export whose local name a forgotten type shares keeps its error.
  const untaggedExports = new Set<string>()
  if (errors.some((message) => forgivable(message, forgotten))) {
    Extractor.invoke(
      prepare({
        ...configObject,
        apiReport: { enabled: false, includeForgottenExports: false },
      }),
      {
        compilerState: result.compilerState,
        localBuild: true,
        messageCallback(message: ExtractorMessage) {
          message.handled = true
          const name = quotedName(message.text)
          if (message.messageId === 'ae-missing-release-tag' && name !== undefined) {
            untaggedExports.add(name)
          }
        },
      },
    )
  }
  const forgiven = errors.filter(
    (message) =>
      forgivable(message, forgotten) && !untaggedExports.has(quotedName(message.text) ?? ''),
  )
  const kept = errors.filter((message) => !forgiven.includes(message)).map(describeMessage)
  // `errorCount` tallies every error-level message, the forgiven ones too: a failure they don't
  // account for is never passed silently.
  if (!result.succeeded && kept.length === 0 && result.errorCount !== forgiven.length) {
    kept.push('API Extractor failed')
  }
  const file = join(config.reportFolder, reportFileName)
  const report = existsSync(file) ? readFileSync(file, 'utf8') : undefined
  return { entry, errors: kept, forgotten: [...forgotten].sort(), report }
}

/** The first double-quoted name in a message's text: `"Opts" is part of …` gives `Opts`. */
function quotedName(text: string): string | undefined {
  return /"([^"]+)"/.exec(text)?.[1]
}

/** An `ae-missing-release-tag` naming a forgotten type, which may need no tag. */
function forgivable(message: ExtractorMessage, forgotten: ReadonlySet<string>): boolean {
  const name = quotedName(message.text)
  return message.messageId === 'ae-missing-release-tag' && name !== undefined && forgotten.has(name)
}

function describeMessage(message: ExtractorMessage): string {
  const where =
    message.sourceFilePath === undefined
      ? ''
      : ` (${message.sourceFilePath}:${message.sourceFileLine ?? 0})`
  return `${message.messageId}: ${message.text}${where}`
}

/** One top-level declaration of a report, and the release tag above it. */
interface ReportBlock {
  readonly tag: 'public' | 'beta' | 'alpha' | 'internal' | 'none'
  /** The block as the report has it, its `// @tag` line included, trimmed. */
  readonly text: string
  /** Whether it declares something the entry exports, rather than a forgotten export. */
  readonly exported: boolean
  /** The name it declares (`interface Foo` gives `Foo`), `undefined` when it can't be read. */
  readonly name: string | undefined
}

const DECLARATION =
  /^(?:export\s+)?(?:declare\s+)?(?:abstract\s+class|const\s+enum|class|interface|type|enum|function|namespace|module|let|var|const)\s+([\w$]+)/

/**
 * The declarations of an API report: its code fence, split at blank lines, each with its release
 * tag (the `// @public` comment API Extractor writes above it), whether it is exported and its
 * name, both read from its first line that isn't a comment.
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
      const code = text.split('\n').find((line) => !line.trimStart().startsWith('//')) ?? ''
      return {
        tag: (tag ?? 'none') as ReportBlock['tag'],
        text,
        exported: /^export\b/.test(code),
        name: DECLARATION.exec(code)?.[1],
      }
    })
}

/**
 * Whether a `@public` declaration changed between two reports. An exported declaration counts
 * when a `@public` one is added, removed or changed, a tier change included. Forgotten exports
 * are grouped by name, whatever their tag, their texts joined in report order: a name in both
 * reports counts when its text changed and either side has a `@public` block, and a name in one
 * report only does not count. A block whose name can't be read is treated as an export.
 * @internal
 */
export function publicApiChanged(before: string | undefined, after: string | undefined): boolean {
  if (before === after) return false
  const oldBlocks = before === undefined ? [] : reportBlocks(before)
  const newBlocks = after === undefined ? [] : reportBlocks(after)
  const publicExports = (blocks: readonly ReportBlock[]): ReadonlySet<string> =>
    new Set(
      blocks
        .filter((block) => block.tag === 'public' && (block.exported || block.name === undefined))
        .map((block) => block.text),
    )
  const old = publicExports(oldBlocks)
  const now = publicExports(newBlocks)
  if (old.size !== now.size || [...now].some((text) => !old.has(text))) return true
  const oldForgotten = forgottenByName(oldBlocks)
  return [...forgottenByName(newBlocks)].some(([name, group]) => {
    const previous = oldForgotten.get(name)
    return (
      previous !== undefined &&
      previous.text !== group.text &&
      (previous.isPublic || group.isPublic)
    )
  })
}

/** The forgotten exports of a report by name: their texts joined, and whether any is `@public`. */
function forgottenByName(
  blocks: readonly ReportBlock[],
): ReadonlyMap<string, { readonly text: string; readonly isPublic: boolean }> {
  const groups = new Map<string, { text: string; isPublic: boolean }>()
  for (const { exported, name, tag, text } of blocks) {
    if (exported || name === undefined) continue
    const group = groups.get(name)
    if (group === undefined) groups.set(name, { text, isPublic: tag === 'public' })
    else {
      group.text += `\n\n${text}`
      group.isPublic ||= tag === 'public'
    }
  }
  return groups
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
