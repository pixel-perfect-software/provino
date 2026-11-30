// The `native-path` command of `bench:loader` (B29e, P50's spike): for test files with no module
// mocks under isolation `none`, how much loading time is left between Provino's module-runner
// wrapper path and Node's own ES-module loader once the caches are warm. One generated corpus of
// TypeScript ES modules, loaded whole in one fresh process per subject (one module graph, as a
// `none` worker holds it), each file's `import()` timed; nothing runs a test.
//
// The subjects:
//   provino      `createProjectLoader` over the config a native project resolves to (the native hoist
//                pass included), the transform cache, V8's code cache and Node's compile cache on, a
//                registry per file at tier `none`. Not `provino run`: a run adds a pool, workers, an
//                environment and a reporter, none of which is the loading path being compared.
//   node-strip   `import()` with `module.registerHooks` stripping TypeScript on every load and
//                `module.enableCompileCache`.
//   node-cached  the same, but the stripped text comes from a file the unmeasured pass wrote, as the
//                transform cache's warm hit does for Provino. Inside its timed `import()`, the sha1
//                and the two reads (the source, then the cached text) mirror the transform cache's own
//                content hash (`packages/transform/src/cache/fingerprint.ts`) and its entry read:
//                they are part of the gap, as they are Provino's.
// The caches are filled by one unmeasured pass of each subject (round 0) before the measured rounds,
// which alternate the order of the subjects. Needs Node 22.15+: below 22.18 the children run with
// `--experimental-strip-types`, which `module.stripTypeScriptTypes` (22.13+) works under. Every
// number is `local`; no bar.
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProcess } from '@provino/harness'
import { median } from '../stats.ts'
import { corpusFiles, libCount } from './native-path-corpus.ts'
import { linkPackage, writeTree } from './packages.ts'

/** The subjects, in the order a round runs them. */
export const NATIVE_PATH_SUBJECTS = ['provino', 'node-strip', 'node-cached'] as const
export type NativePathSubject = (typeof NATIVE_PATH_SUBJECTS)[number]

/** The packages the corpus imports, linked from the bench's own `node_modules`. */
export const NATIVE_PATH_EXTERNALS = ['zod', 'date-fns'] as const

/** What one child process reports: its files' load times, in corpus order. */
export interface NativePathChild {
  readonly subject: NativePathSubject
  readonly files: number
  readonly loadMs: readonly number[]
  /** Time to load the whole corpus, from the first import's start to the last one's end. */
  readonly totalMs: number
  /** The sum of every file's `value`: equal across subjects when they ran the same code. */
  readonly checksum: number
}

/** One subject's samples pooled across its measured runs. */
export interface SubjectSummary {
  readonly subject: NativePathSubject
  readonly runs: number
  /** The median over every file of every run. */
  readonly perFileMedianMs: number
  /** The median over runs of each run's median file. */
  readonly runMediansMs: readonly number[]
  /** The first file of each run: it pays the one-time costs (a library's first load, lazy setup). */
  readonly firstFileMedianMs: number
  /** The median over files 2..N of every run, with the first file left out. */
  readonly restPerFileMedianMs: number
  readonly totalMedianMs: number
  readonly checksum: number
}

/** Pools a subject's runs; the checksums must agree or the runs were not the same code. */
export function summarize(
  subject: NativePathSubject,
  runs: readonly NativePathChild[],
): SubjectSummary {
  const first = runs[0]
  if (first === undefined) throw new RangeError(`no runs of ${subject}`)
  for (const run of runs) {
    if (run.checksum !== first.checksum || run.loadMs.length !== first.loadMs.length) {
      throw new Error(
        `${subject}: runs disagree (checksum ${run.checksum} against ${first.checksum})`,
      )
    }
  }
  return {
    subject,
    runs: runs.length,
    perFileMedianMs: median(runs.flatMap((run) => run.loadMs)),
    runMediansMs: runs.map((run) => median(run.loadMs)),
    firstFileMedianMs: median(runs.map((run) => run.loadMs[0] ?? 0)),
    restPerFileMedianMs: median(runs.flatMap((run) => run.loadMs.slice(1))),
    totalMedianMs: median(runs.map((run) => run.totalMs)),
    checksum: first.checksum,
  }
}

/** `numerator / denominator`, or `null` when the denominator is not a positive number. */
export function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 && Number.isFinite(denominator) ? numerator / denominator : null
}

const round = (value: number | null, digits = 3): number | null =>
  value === null ? null : Number(value.toFixed(digits))

/** One JSON line of the leg, labelled `local`. */
const line = (fields: Record<string, unknown>): string =>
  JSON.stringify({ leg: 'native-path', label: 'local', ...fields })

/** One subject's JSON line, labelled `local`. */
export function subjectLine(summary: SubjectSummary): string {
  return line({
    subject: summary.subject,
    runs: summary.runs,
    perFileMedianMs: round(summary.perFileMedianMs),
    restPerFileMedianMs: round(summary.restPerFileMedianMs),
    firstFileMedianMs: round(summary.firstFileMedianMs),
    totalMedianMs: round(summary.totalMedianMs, 2),
    runMediansMs: summary.runMediansMs.map((value) => round(value)),
    checksum: summary.checksum,
  })
}

/** The ratio line: Provino's per-file median over each Node subject's (above 1: Provino is slower). */
export function ratioLine(summaries: readonly SubjectSummary[]): string {
  const of = (subject: NativePathSubject): SubjectSummary | undefined =>
    summaries.find((summary) => summary.subject === subject)
  const provino = of('provino')
  const against = (subject: 'node-strip' | 'node-cached') => {
    const node = of(subject)
    return provino === undefined || node === undefined
      ? null
      : {
          perFile: round(ratio(provino.perFileMedianMs, node.perFileMedianMs)),
          restPerFile: round(ratio(provino.restPerFileMedianMs, node.restPerFileMedianMs)),
          total: round(ratio(provino.totalMedianMs, node.totalMedianMs)),
        }
  }
  return line({
    ratio: 'provino / node',
    nodeStrip: against('node-strip'),
    nodeCached: against('node-cached'),
  })
}

/**
 * Node's own flags for a child: below 22.18 type stripping is behind a flag (this leg chooses to pass
 * it, not to refuse the older Node: 22.15 runs the leg, with `module.stripTypeScriptTypes`).
 */
function stripFlags(): string[] {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
  return major < 22 || (major === 22 && minor < 18) ? ['--experimental-strip-types'] : []
}

/** The arguments to `node` that run `subject`'s child on `root`. */
export function childArgs(
  subject: NativePathSubject,
  root: string,
  files: number,
  cacheDir: string,
): string[] {
  const dir = fileURLToPath(new URL('.', import.meta.url))
  return subject === 'provino'
    ? [
        ...stripFlags(),
        '--disable-warning=ExperimentalWarning',
        '--conditions=provino-source',
        join(dir, 'native-path-provino.ts'),
        root,
        String(files),
        cacheDir,
      ]
    : [
        ...stripFlags(),
        '--disable-warning=ExperimentalWarning',
        join(dir, 'native-path-node.ts'),
        subject,
        root,
        String(files),
        cacheDir,
      ]
}

async function runChild(
  subject: NativePathSubject,
  root: string,
  files: number,
  cacheDir: string,
): Promise<NativePathChild> {
  const result = await runProcess(process.execPath, childArgs(subject, root, files, cacheDir), {
    cwd: root,
    env: { ...process.env, NO_COLOR: '1' },
    timeoutMs: 600_000,
    keepStreams: true,
  })
  if (result.exitCode !== 0) {
    throw new Error(`native-path ${subject} exited with ${result.exitCode}:\n${result.output}`)
  }
  const record = result.streams?.stdout.split('\n').find((text) => text.startsWith('{'))
  if (record === undefined)
    throw new Error(`native-path ${subject} printed no record:\n${result.output}`)
  return JSON.parse(record) as NativePathChild
}

/** Writes the corpus under `root` and links the externals into its `node_modules`. */
export async function writeCorpus(root: string, files: number): Promise<void> {
  await writeTree(root, corpusFiles(files))
  for (const name of NATIVE_PATH_EXTERNALS) linkPackage(root, name)
}

/** The options of `nativePathLines`. */
export interface NativePathOptions {
  readonly files: number
  readonly runs: number
  readonly keep: boolean
}

/** Runs the leg and returns its JSON lines: a header, a line per subject, the ratios. */
export async function nativePathLines(options: NativePathOptions): Promise<string[]> {
  if (options.files < 2)
    throw new RangeError('--files must be at least 2: the first file is reported apart')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-native-path-')))
  try {
    await writeCorpus(root, options.files)
    // Each subject has its own cache directory, so one subject's warm-up never helps another.
    const cacheDirOf = (subject: NativePathSubject): string => join(root, `.cache-${subject}`)
    const measured: Record<NativePathSubject, NativePathChild[]> = {
      provino: [],
      'node-strip': [],
      'node-cached': [],
    }
    // Round 0 fills the caches and is dropped. The order alternates, so no subject always runs on
    // a machine another just warmed.
    for (let run = 0; run <= options.runs; run++) {
      const order = run % 2 === 0 ? NATIVE_PATH_SUBJECTS : [...NATIVE_PATH_SUBJECTS].reverse()
      for (const subject of order) {
        const child = await runChild(subject, root, options.files, cacheDirOf(subject))
        if (run > 0) measured[subject].push(child)
      }
    }
    const summaries = NATIVE_PATH_SUBJECTS.map((subject) => summarize(subject, measured[subject]))
    const checksums = new Set(summaries.map((summary) => summary.checksum))
    if (checksums.size !== 1)
      throw new Error(`the subjects ran different code: checksums ${[...checksums].join(', ')}`)
    const compileEntries = readdirSync(join(cacheDirOf('node-strip'), 'compile'), {
      recursive: true,
    }).length
    return [
      line({
        node: process.version,
        files: options.files,
        libs: libCount(options.files),
        runs: options.runs,
        warmPasses: 1,
        isolation: 'none',
        nodeCompileCacheEntries: compileEntries,
        ...(options.keep ? { root } : {}),
      }),
      ...summaries.map(subjectLine),
      ratioLine(summaries),
    ]
  } finally {
    if (!options.keep) rmSync(root, { recursive: true, force: true })
  }
}
