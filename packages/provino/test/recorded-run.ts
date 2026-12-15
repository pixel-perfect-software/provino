// A recorded fixture run by `provino jest`, and the comparison with its Jest 30.5.2 golden, shared
// by every test that holds `provino jest` to a `run` recording (`jest-json`, and B23e's ecosystem
// and IDE replays). `provinoOn` does what the recorder does around the runner: the project under
// `.work/` (so packages resolve from this package's devDependencies), the recorder's environment
// (`replayEnv`), each `before` entry first, then the captured run; `assertMatchesGolden` reads
// every capture through the same steps the recorder applies (roots, `keepLines`, `sortStdout`,
// `mask`, times) and compares it with the golden's, with no step of its own.
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Json, normalizedJson, observedText } from './mask.ts'
import {
  FIXTURES,
  loadFixture,
  materialize,
  type RecordedFixture,
  type RecordedManifest,
  sortedByProject,
  sortedByProjectJson,
} from './recorded.ts'
import { outputFree, spawnCli, testRunner } from './support.ts'

// The recorder's text normalizer, loaded by path: `provino` may not import `@provino/harness` (the
// harness depends on it), as `watch-goldens.ts` loads the harness's watch pieces.
const { createNormalizer } = (await import(
  new URL('../../harness/src/normalize.ts', import.meta.url).href
)) as {
  readonly createNormalizer: (context: {
    readonly rootDir: string
    readonly extraRoots?: readonly string[]
  }) => { readonly text: (text: string) => string }
}

/** Inside this package, so the packages a fixture's config names resolve from `node_modules`. */
export const WORK: string = fileURLToPath(new URL('../.work/', import.meta.url))

/** The real directory of a package the harness installs (the project's own copy, as pnpm links it). */
export function packageDir(name: string): string {
  const require = createRequire(join(FIXTURES, 'x.js'))
  return dirname(require.resolve(`${name}/package.json`))
}

/**
 * Links the environment packages the harness installs into `<parent>/node_modules`, which a
 * project below `parent` finds by the upward walk (a fixture's config names them bare).
 */
export async function linkEnvironments(parent: string): Promise<void> {
  await mkdir(join(parent, 'node_modules'), { recursive: true })
  for (const name of ['jest-environment-jsdom', 'jest-environment-node']) {
    await rm(join(parent, 'node_modules', name), { force: true })
    await symlink(packageDir(name), join(parent, 'node_modules', name))
  }
}

/** Where the recorder's own run writes Jest's results. */
export const RESULTS = '.harness-out/jest.json'

/** What `provinoOn` takes. */
export interface ProvinoOnOptions {
  /** Where the project goes (default `.work/` of this package). */
  readonly parent?: string
  /** A run still going after this is killed (default 120 s). */
  readonly deadlineMs?: number
  /**
   * The captured run's own arguments in place of the fixture's `run.argv.jest`, for the same
   * project under another flag (`-i` in place of `-w 1`) held to the same golden.
   */
  readonly argv?: readonly string[]
  /**
   * Keys written over the project's Jest config, for the same project under a key the recorder
   * owns (a `transform` of the project's own) held to the same golden.
   */
  readonly config?: Readonly<Record<string, unknown>>
}

/** One `provino jest` run of a fixture, read as the recorder reads its own. */
/**
 * What the run's transform cache holds for one file (`node_modules/.cache/provino/t`, read before
 * the project is removed): the file, the format of the code stored and, for a file the ts-jest
 * stand-in sent back to ts-jest, the guard's reason. A file that ran through ts-jest has a `cjs`
 * record (ts-jest's output) or a fallback note; one Provino compiled itself has an `esm` record
 * when it has module syntax.
 */
export interface CachedTransform {
  /** The file's path relative to the project, or `null` for an entry that names none. */
  readonly file: string | null
  readonly format: string
  /** `guard: reason` for a note left by a file sent back to ts-jest, else `null`. */
  readonly fallback: string | null
}

const FALLBACK_NOTE = 'provino:stand-in-fallback:'

/** The entries of the transform cache under `root`, sorted by file. */
export async function readTransformCache(root: string): Promise<readonly CachedTransform[]> {
  const dir = join(root, 'node_modules', '.cache', 'provino', 't')
  const out: CachedTransform[] = []
  const rel = (file: string): string => (file.startsWith(root) ? file.slice(root.length + 1) : file)
  for (const shard of await readdir(dir).catch(() => [] as string[])) {
    if (!/^[0-9a-f]{2}$/.test(shard)) continue
    for (const name of await readdir(join(dir, shard))) {
      const bytes = await readFile(join(dir, shard, name)).catch(() => null)
      if (bytes === null) continue
      const newline = bytes.indexOf(10)
      if (newline < 0 || bytes[0] !== 123) continue
      const header = JSON.parse(bytes.subarray(0, newline).toString()) as {
        readonly format: string
        readonly codeBytes: number
        readonly mapBytes: number
        readonly diagnostics: readonly { readonly message: string }[]
      }
      const note = header.diagnostics.find((entry) => entry.message.startsWith(FALLBACK_NOTE))
      if (note !== undefined) {
        const [file = '', reason = ''] = note.message.slice(FALLBACK_NOTE.length).split('\t')
        out.push({ file: rel(file), format: header.format, fallback: reason })
        continue
      }
      const body = bytes.subarray(newline + 1)
      const map = body.subarray(header.codeBytes, header.codeBytes + header.mapBytes).toString()
      let file: string | null = null
      try {
        const sources = (JSON.parse(map) as { readonly sources?: readonly string[] }).sources
        file = sources?.[0] === undefined ? null : rel(resolve(root, sources[0]))
      } catch {
        // An entry with no map names no file.
      }
      out.push({ file, format: header.format, fallback: null })
    }
  }
  return out.sort((a, b) => (a.file ?? '').localeCompare(b.file ?? ''))
}

export interface RecordedRun {
  /** What the run's transform cache holds, file by file (see `CachedTransform`). */
  readonly transforms: readonly CachedTransform[]
  /** Each stream exactly as the run wrote it, before any capture rule reads it. */
  readonly raw: { readonly stdout: string; readonly stderr: string }
  readonly fixture: RecordedFixture
  readonly code: number | null
  /** Each captured stream as the recording holds it: roots, kept lines, sorted, masked. */
  readonly stdout: string
  readonly stderr: string
  /** Each `file:` capture's text as the recording holds it, `null` when the run left none. */
  readonly files: Readonly<Record<string, string | null>>
  /** Each `json:` capture, normalized as the recorder does (`<root>`, `<frames>`, times, masks). */
  readonly json: Readonly<Record<string, Json | null>>
  /**
   * A `json:` capture parsed and not normalized, or (outside `run.exact`) the recorder's own
   * `RESULTS`; `null` when the run wrote none. It **throws** for a file that was never read, so a
   * test of an exact run can't compare a missing `RESULTS` with a missing `RESULTS` and pass.
   */
  rawJson(file: string): Json | null
}

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

type RunSpec = NonNullable<RecordedManifest['run']>

/**
 * The recorder's `sortStdout`, on kept lines (a stream) or on a whole file (as one line).
 * `'project'` and `'project-json'` are `recorded.ts`'s copies of the recorder's own.
 */
function sortedLines(
  lines: readonly string[],
  mode: NonNullable<RunSpec['sortStdout']>,
  what: string,
): string {
  if (mode === true) return lines.toSorted(byCodePoint).join('\n')
  if (mode === 'project') return sortedByProject(lines).join('\n')
  if (mode === 'project-json') return sortedByProjectJson(lines).join('\n')
  let parsed: unknown
  try {
    parsed = JSON.parse(lines.join('\n'))
  } catch {
    parsed = undefined
  }
  assert.ok(
    Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string'),
    `${what}: sortStdout is "json" but the kept lines are not one JSON array of strings`,
  )
  return (parsed as string[]).toSorted(byCodePoint).join('\n')
}

/**
 * The text as the recorder normalized it before anything else (`record.ts`): under `run.raw` the
 * roots as `<root>` alone, else the harness's normalizer's `text` (the roots, and the code frames,
 * durations, placeholders and stacks it reduces).
 */
function normalizedForRecording(
  text: string,
  spec: RunSpec | undefined,
  roots: readonly string[],
): string {
  if (spec?.raw === true) return observedText(text, { roots })
  const [rootDir = '', ...extraRoots] = roots
  return createNormalizer({ rootDir, extraRoots }).text(text)
}

/**
 * A captured stream as the recorder records it (`observedOf`): normalized as the recorder did
 * (`normalizedForRecording`), the lines `keepLines` keeps, `sortStdout` (`true` sorts the lines, `'json'` the elements of the one array
 * they make, `'project'` groups them by `[project]` tag, `'project-json'` sorts a JSON array's
 * entries by `projectName`), then `mask`.
 */
export function recordedStream(
  text: string,
  spec: RunSpec | undefined,
  roots: readonly string[],
  what = 'a stream',
): string {
  const kept = observedText(normalizedForRecording(text, spec, roots), {
    roots: [],
    keepLines: spec?.keepLines,
  })
  const sorted =
    spec?.sortStdout === undefined ? kept : sortedLines(kept.split('\n'), spec.sortStdout, what)
  return observedText(sorted, { roots: [], mask: spec?.mask })
}

/**
 * A `file:` capture as the recorder records it: normalized as the recorder did, then (only under
 * `sortStdout: "json"`, which the recorder applies to every captured file too) the elements of the
 * one array the text is, sorted, then `mask`. `sortStdout: true` leaves a file alone.
 */
export function recordedFile(
  text: string,
  spec: RunSpec | undefined,
  roots: readonly string[],
  what = 'a file',
): string {
  const rooted = normalizedForRecording(text, spec, roots)
  const sorted = spec?.sortStdout === 'json' ? sortedLines([rooted], 'json', what) : rooted
  return observedText(sorted, { roots: [], mask: spec?.mask })
}

// A copy of the recorder's `internal/runner-config.ts` (`LOCALE`, `INHERITED_NOISE`, `runnerEnv`)
// and `internal/scm.ts` (`hermeticGitEnv`): `provino` may not import the harness. Change all.
const LOCALE = 'C.UTF-8'
const INHERITED_NOISE: ReadonlySet<string> = new Set([
  'NODE_TEST_CONTEXT',
  'FORCE_COLOR',
  'NODE_ENV',
  'JEST_WORKER_ID',
  'VITEST',
  'COLUMNS',
  'AI_AGENT',
  'AUGMENT_AGENT',
  'CLAUDECODE',
  'CLAUDE_CODE',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'COPILOT_AGENT',
  'COPILOT_CLI',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'GITHUB_ACTIONS',
  'GOOSE_PROVIDER',
  'JUNIE_DATA',
  'JUNIE_SHIM_PATH',
  'OPENCODE',
  'REPL_ID',
])
const SCM_DATE = '2026-01-01T00:00:00Z'
const GIT_CONFIG: readonly (readonly [string, string])[] = [
  ['user.name', 'provino'],
  ['user.email', 'provino@example.invalid'],
  ['commit.gpgsign', 'false'],
  ['tag.gpgsign', 'false'],
  ['init.defaultBranch', 'main'],
  ['core.excludesFile', '/dev/null'],
  ['core.hooksPath', '/dev/null'],
]
function hermeticGitEnv(ceiling: string): Record<string, string> {
  return {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_DATE: SCM_DATE,
    GIT_COMMITTER_DATE: SCM_DATE,
    GIT_CEILING_DIRECTORIES: ceiling,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(GIT_CONFIG.length),
    ...Object.fromEntries(
      GIT_CONFIG.flatMap(([key, value], index) => [
        [`GIT_CONFIG_KEY_${index}`, key],
        [`GIT_CONFIG_VALUE_${index}`, value],
      ]),
    ),
  }
}

/**
 * The environment the recorder gives the runner, for the project at `root`: this process's, minus
 * its `GIT_*` variables, `LC_*`, `LANGUAGE`, the recorder's noise list and what `detectOutput`
 * reads (`outputFree`), then `CI=1`, `NO_COLOR=1`, `TZ=UTC`, the locale, the hermetic git
 * environment (a ceiling at the project's parent, so git can't find the checkout's repository)
 * and the fixture's `env`, and last every `null` of that `env` removed from the result, whether
 * the variable was inherited or the recorder's own.
 */
export function replayEnv(manifest: RecordedManifest, root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(outputFree(process.env))) {
    if (name.startsWith('GIT_') || name.startsWith('LC_') || name === 'LANGUAGE') continue
    if (INHERITED_NOISE.has(name)) continue
    env[name] = value
  }
  const given = Object.entries(manifest.env ?? {})
  Object.assign(
    env,
    { CI: '1', NO_COLOR: '1', TZ: 'UTC', LANG: LOCALE, LC_ALL: LOCALE },
    hermeticGitEnv(dirname(root)),
    Object.fromEntries(given.filter((entry): entry is [string, string] => entry[1] !== null)),
  )
  for (const [name, value] of given) if (value === null) delete env[name]
  return env
}

/** The arguments `provino` is started with for one run, and the flags before its bin. */
export function replayCommand(
  fixture: RecordedFixture,
  root: string,
  extra: readonly string[],
): { readonly args: string[]; readonly nodeArgs: readonly string[] } {
  const exact = fixture.manifest.run?.exact === true
  return {
    args: exact
      ? ['jest', ...extra]
      : [
          'jest',
          `--config=${join(root, 'jest.config.json')}`,
          '--ci',
          ...extra,
          '--json',
          `--outputFile=${RESULTS}`,
        ],
    nodeArgs: fixture.manifest.nodeFlags ?? [],
  }
}

/** The Node major this process runs on. */
const NODE_MAJOR: number = Number.parseInt(process.versions.node, 10)

/**
 * Why the fixture's Jest golden is not checked on `nodeMajor` (its manifest's `nodeMajors`), in
 * the harness's wording (`notCheckedOnNodeReason` in `fixture.ts`; `provino` may not import the
 * harness), or `false` when it is checked here.
 */
export function notCheckedOnNode(
  manifest: RecordedManifest,
  nodeMajor: number = NODE_MAJOR,
): string | false {
  const majors = manifest.nodeMajors?.jest
  if (majors === undefined || majors.includes(nodeMajor)) return false
  return `checked on Node ${majors.join(', ')} only (this is ${nodeMajor})`
}

/**
 * Whether the test must not compare this fixture on this Node: a golden pinned to other majors is
 * skipped (`t.skip(reason)`, which node:test and Provino both report as skipped) and the caller
 * returns, so it is never passed unchecked. `describeRecorded` asks it for every fixture of a
 * group; a test that calls `provinoOn` on a pinned fixture asks it first, and `runFixture` throws
 * for one that did not.
 */
export async function skippedOnThisNode(
  t: { skip(note: string): unknown },
  fixture: string | RecordedFixture,
  nodeMajor: number = NODE_MAJOR,
): Promise<boolean> {
  const read = typeof fixture === 'string' ? await loadFixture(fixture) : fixture
  const reason = notCheckedOnNode(read.manifest, nodeMajor)
  if (reason === false) return false
  t.skip(`${read.id}: ${reason}`)
  return true
}

/** `provinoOn` for a fixture already read. */
export async function runFixture(
  fixture: RecordedFixture,
  options: ProvinoOnOptions = {},
): Promise<RecordedRun> {
  const id = fixture.id
  const pinned = notCheckedOnNode(fixture.manifest)
  if (pinned !== false) {
    throw new Error(`${id}: the golden is ${pinned}; ask skippedOnThisNode(t, …) before running it`)
  }
  const spec = fixture.manifest.run
  if (fixture.manifest.scm !== undefined) {
    throw new Error(
      `${id}: the fixture has "scm", which provinoOn does not build yet (the recorder runs its steps in the work directory); lift jest-changed.test.ts's runner when a phase needs it`,
    )
  }
  const project = await materialize(fixture, {
    parent: options.parent ?? WORK,
    ...(options.config === undefined ? {} : { config: options.config }),
  })
  const exact = spec?.exact === true
  const { root } = project
  try {
    await mkdir(join(root, '.harness-out'), { recursive: true })
    const baseEnv = replayEnv(fixture.manifest, root)
    const start = (extra: readonly string[]) => {
      const command = replayCommand(fixture, root, extra)
      return spawnCli(command.args, {
        cwd: join(root, spec?.cwd ?? '.'),
        baseEnv,
        nodeArgs: command.nodeArgs,
        deadlineMs: options.deadlineMs ?? 120_000,
      })
    }
    for (const entry of fixture.manifest.before ?? []) {
      await start(entry.argv)
      await rm(join(root, RESULTS), { force: true })
    }
    const ended = await start(options.argv ?? spec?.argv?.jest ?? [])

    const roots = [root]
    const files: Record<string, string | null> = {}
    const json: Record<string, Json | null> = {}
    const raw: Record<string, Json | null> = {}
    const readText = (file: string) => readFile(join(root, file), 'utf8').catch(() => null)
    for (const entry of spec?.capture ?? []) {
      const file = entry.slice(entry.indexOf(':') + 1)
      if (entry.startsWith('file:')) {
        const text = await readText(file)
        files[file] = text === null ? null : recordedFile(text, spec, roots, file)
      } else if (entry.startsWith('json:')) {
        // `json:stdout` and `json:stderr` are the stream itself (the recorder's `observedOf`).
        const text =
          file === 'stdout' ? ended.stdout : file === 'stderr' ? ended.stderr : await readText(file)
        // The recorder treats an empty capture as a run that wrote nothing; so does the replay.
        if (text !== null && text.trim() === '') {
          if (spec?.missingJson?.includes(entry) !== true) {
            throw new Error(
              `${id}: "${entry}" is empty: the run wrote no JSON to ${file} (list "${entry}" in "missingJson" if that is what the run shows)`,
            )
          }
        }
        const value = text === null || text.trim() === '' ? null : (JSON.parse(text) as Json)
        raw[file] = value
        json[file] =
          value === null
            ? null
            : normalizedJson(value, {
                roots,
                timeKeys: spec?.timeKeys ?? [],
                maskKeys: spec?.maskKeys,
                mask: spec?.mask,
              })
      }
    }
    // The recorder's own results file exists only when the recorder passed `--outputFile`.
    if (!exact && !(RESULTS in raw)) {
      const text = await readText(RESULTS)
      raw[RESULTS] = text === null ? null : (JSON.parse(text) as Json)
    }
    // The recorder reads only the streams a fixture captures; `sortStdout` must not fail on the rest.
    const captured = (stream: string): boolean => spec?.capture.includes(stream) ?? false
    // Reading a stream the fixture does not capture throws, as `rawJson` does for an uncaptured file.
    const streamOf = (stream: 'stdout' | 'stderr'): string => {
      if (!captured(stream)) {
        throw new Error(
          `${id}: ${stream} was not captured: capture it ("${stream}" in run.capture)`,
        )
      }
      return recordedStream(ended[stream], spec, roots, `${id} ${stream}`)
    }
    const transforms = await readTransformCache(root)
    return {
      fixture,
      transforms,
      raw: { stdout: ended.stdout, stderr: ended.stderr },
      code: ended.code,
      get stdout() {
        return streamOf('stdout')
      },
      get stderr() {
        return streamOf('stderr')
      },
      files,
      json,
      rawJson(file) {
        const value = raw[file]
        if (value === undefined) {
          throw new Error(
            `${id}: "${file}" was not read: capture it as json:${file}${
              exact ? ' (under run.exact the recorder writes no results file of its own)' : ''
            }`,
          )
        }
        return value
      },
    }
  } finally {
    await project.dispose()
  }
}

/**
 * Runs the fixture's project through `provino jest` as the recorder runs Jest: the recorder's
 * environment, each `before` entry (their output dropped, and the results they wrote removed), then
 * the captured run. Under `run.exact` the arguments are exactly the fixture's, started in the
 * project's root where the recorder's `jest.config.json` is found; else `--config`, `--ci`, the
 * fixture's arguments and `--json --outputFile=.harness-out/jest.json`, as the recorder passes
 * them. A fixture with `scm` is refused.
 */
export async function provinoOn(id: string, options: ProvinoOnOptions = {}): Promise<RecordedRun> {
  return runFixture(await loadFixture(id), options)
}

/** A difference a test accepts, pinned: it fails when either side moves or the two agree. */
export interface DeclaredDifference {
  /** What the golden holds (the recording still has to say this), read through `view`. */
  readonly golden: unknown
  /** What Provino gives (it still has to give this), read through `view`. */
  readonly provino: unknown
  readonly reason: string
  /**
   * The part of a capture the pins are about (default: all of it), for a capture too large to write
   * out whole, such as a results file: both sides are read through it, and what it leaves out is
   * not compared.
   */
  readonly view?: (capture: unknown) => unknown
}

/**
 * Holds every capture of `run` to the golden's: the exit code, each stream, each `file:` and
 * `json:`. Both sides of a `json:` capture are the recorder's own normalization (`mask.ts` is its
 * copy, including the order of `testResults` and of path-keyed maps), so nothing is reordered here.
 * `declared` names the captures (`exitCode`, `stdout`, `stderr`, `file:<path>`, `json:<path>`)
 * where Provino differs on purpose: each pins what both sides hold, so the entry fails when the
 * golden is re-recorded, Provino changes, or the difference goes away.
 */
export function assertMatchesGolden(
  id: string,
  run: RecordedRun,
  options: { readonly declared?: Readonly<Record<string, DeclaredDifference>> } = {},
): void {
  const spec = run.fixture.manifest.run
  assert.ok(spec !== undefined, `${id}: the fixture has no "run" to compare`)
  const observed = run.fixture.golden.observed
  assert.ok(observed !== undefined, `${id}: the golden has no "observed"; record the fixture again`)
  const declared = options.declared ?? {}
  for (const key of Object.keys(declared)) {
    assert.ok(spec.capture.includes(key), `${id}: declared "${key}" is not a capture`)
  }
  const compare = (key: string, golden: unknown, provino: unknown): void => {
    const entry = declared[key]
    if (entry === undefined) {
      assert.deepEqual(provino, golden, `${id}: ${key} differs from Jest's`)
      return
    }
    const view = entry.view ?? ((capture: unknown): unknown => capture)
    assert.deepEqual(
      view(golden),
      entry.golden,
      `${id}: ${key}: the golden is no longer what is declared`,
    )
    assert.deepEqual(
      view(provino),
      entry.provino,
      `${id}: ${key}: Provino gives something else now`,
    )
    assert.notDeepEqual(
      view(provino),
      view(golden),
      `${id}: ${key}: the declared difference is gone`,
    )
  }
  for (const entry of spec.capture) {
    const file = entry.slice(entry.indexOf(':') + 1)
    if (entry === 'exitCode') compare(entry, observed.exitCode, run.code)
    else if (entry === 'stdout') compare(entry, observed.stdout, run.stdout)
    else if (entry === 'stderr') compare(entry, observed.stderr, run.stderr)
    else if (entry.startsWith('file:')) {
      const golden = observed.files?.[file]
      assert.notEqual(golden, undefined, `${id}: the golden has no ${entry}`)
      compare(entry, golden, run.files[file])
    } else {
      const golden = observed.json?.[file]
      assert.notEqual(golden, undefined, `${id}: the golden has no ${entry}`)
      compare(entry, golden, run.json[file])
    }
  }
}

/** A fixture a group holds to its golden: its id, or its id and what it shows (the test's title). */
export type RecordedEntry = string | readonly [id: string, shows: string]

/** What `describeRecorded` takes beside the group and its fixtures. */
export interface DescribeRecordedOptions {
  /** Recorded fixtures of the group not held yet; the caller says why beside the list. */
  readonly leftOut?: readonly string[]
  /** How each fixture is run (`provinoOn`'s options). */
  readonly run?: ProvinoOnOptions
}

/**
 * A `describe` block that holds a group of recorded fixtures to their goldens with
 * `assertMatchesGolden`, after checking the group is complete: the fixtures named (held or left
 * out) are exactly the group's on disk. `group` is an id prefix (`ecosystem/custom-snapshot-`:
 * every fixture whose id starts with it) or the group's ids, each of which must be recorded.
 */
export function describeRecorded(
  title: string,
  group: string | ReadonlySet<string>,
  fixtures: readonly RecordedEntry[],
  options: DescribeRecordedOptions = {},
): void {
  const entries = fixtures.map((entry) =>
    typeof entry === 'string' ? ([entry, ''] as const) : entry,
  )
  const named = [...entries.map(([id]) => id), ...(options.leftOut ?? [])].toSorted()
  const inGroup = (id: string): boolean =>
    typeof group === 'string' ? id.startsWith(group) : group.has(id)
  const areas = new Set(
    (typeof group === 'string' ? [group] : [...group]).map((id) => id.slice(0, id.indexOf('/'))),
  )
  // On the runner that loaded the calling file: node:test's describe would register nothing in a
  // Provino worker, and the bootstrap set keeps some callers on node:test.
  const { describe, it } = testRunner()
  describe(title, () => {
    it('holds every recorded fixture of the group, or leaves it out by name', async () => {
      const recorded: string[] = []
      for (const area of areas) {
        for (const name of await readdir(join(FIXTURES, area))) {
          if (inGroup(`${area}/${name}`)) recorded.push(`${area}/${name}`)
        }
      }
      assert.deepEqual(named, recorded.toSorted(), 'the fixtures named are the group on disk')
      if (typeof group !== 'string') assert.deepEqual(named, [...group].toSorted())
    })
    for (const [id, shows] of entries) {
      it(shows === '' ? `${id} gives Jest's results` : `${id}: ${shows}`, async (t) => {
        if (await skippedOnThisNode(t, id)) return
        assertMatchesGolden(id, await provinoOn(id, options.run))
      })
    }
  })
}
