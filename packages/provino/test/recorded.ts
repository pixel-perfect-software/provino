// A harness fixture as a project to run: its test files and `files` tree written to $TMPDIR with
// a Jest config made of the recorder's own base and the fixture's overlay, and the real Jest's
// golden for it. `provino` may not import `@provino/harness` (the harness depends on it), so the
// fixtures are read as the files they are.
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Json } from './mask.ts'

/** `packages/harness/fixtures/`. */
export const FIXTURES: string = fileURLToPath(new URL('../../harness/fixtures/', import.meta.url))

/** What a fixture's `fixture.json` says that a run needs. */
export interface RecordedManifest {
  readonly description: string
  /** Set in the runner's environment; `null` removes a variable the recorder sets. */
  readonly env?: Readonly<Record<string, string | null>>
  readonly config?: { readonly jest?: Readonly<Record<string, unknown>> }
  /** The per-test mock cleanup, by `MockPolicy.between`'s names; Jest's keys in the config. */
  readonly mockCleanup?: Readonly<Partial<Record<'clear' | 'reset' | 'restore', boolean>>>
  readonly files?: { readonly jest?: Readonly<Record<string, string>> }
  /** Installed into `node_modules/<name>/` before the run. */
  readonly packages?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /** Runs before the captured one, with these arguments added (Jest's cache and history carry over). */
  /** Flags for `node` before the runner's bin (here: before the `provino` bin). */
  readonly nodeFlags?: readonly string[]
  /** The Node majors a profile's golden is checked on (the harness's `nodeMajors`); absent: every one. */
  readonly nodeMajors?: { readonly jest?: readonly number[] }
  /** A repository the recorder builds in the work directory: not supported by `provinoOn` yet. */
  readonly scm?: unknown
  readonly before?: readonly { readonly argv: readonly string[] }[]
  readonly run?: {
    /** The runner gets exactly `argv.jest`: no `--config`, `--ci`, `--json` or `--outputFile`. */
    readonly exact?: true
    /** The streams and files were recorded as the runner wrote them (roots, `keepLines`, `mask`). */
    readonly raw?: true
    /** `true` sorts the kept lines; `'json'` sorts the elements of the one JSON array they make. */
    readonly sortStdout?: true | 'json' | 'project' | 'project-json'
    /** `json:` captures the run may leave unwritten: they record as `null`. */
    readonly missingJson?: readonly string[]
    readonly argv?: { readonly jest?: readonly string[] }
    readonly capture: readonly string[]
    /** The lines of a stream the recording kept: a regular expression's source. */
    readonly keepLines?: string
    /** JSON keys whose numbers a `json:` capture recorded as `"<time>"`. */
    readonly timeKeys?: readonly string[]
    /** Regular-expression sources the recording replaced with `<masked>`. */
    readonly mask?: readonly string[]
    /** JSON keys whose strings the recording replaced with `<masked>` (Istanbul's `hash`). */
    readonly maskKeys?: readonly string[]
    /** The directory, relative to the root, the runner was started in. */
    readonly cwd?: string
  }
}

const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * `sortStdout: 'project'` as the recorder applies it (`sortedByProject` in
 * `packages/harness/src/record.ts`; `provino` may not import the harness): lines grouped by their
 * leading `[project]` tag, each group in its own order. A line with no tag stays with the tagged
 * line before it; one before any tag keeps its place at the top.
 * A copy: change both (`recorded-run.test.ts` holds them equal).
 */
export function sortedByProject(lines: readonly string[]): string[] {
  let current = ''
  const keyed = lines.map((line) => {
    const tagged = /^\[([^\]]*)\]/.exec(line)
    if (tagged !== null) current = tagged[1] ?? ''
    return { line, tag: current }
  })
  return keyed.toSorted((a, b) => byCodePoint(a.tag, b.tag)).map((entry) => entry.line)
}

/**
 * `sortStdout: 'project-json'` as the recorder applies it (`sortedByProjectJson` in
 * `packages/harness/src/record.ts`): the one JSON array the lines make up, its entries stably
 * sorted by `projectName`, printed with two-space indentation. Blank or no lines stay as they are.
 * A copy: change both (`recorded-run.test.ts` holds them equal).
 */
export function sortedByProjectJson(lines: readonly string[]): string[] {
  if (lines.every((line) => line === '')) return [...lines]
  const parsed: unknown = JSON.parse(lines.join('\n'))
  if (!Array.isArray(parsed))
    throw new Error('sortStdout is "project-json" but the lines are not one JSON array')
  const name = (entry: unknown): string => {
    const value = (entry as { projectName?: unknown } | null)?.projectName
    return typeof value === 'string' ? value : ''
  }
  return [
    JSON.stringify(
      parsed.toSorted((a, b) => byCodePoint(name(a), name(b))),
      null,
      2,
    ),
  ]
}

/** The part of a Jest golden these tests read. */
export interface RecordedGolden {
  readonly files: readonly {
    readonly file: string
    readonly status: string
    readonly tests?: readonly {
      readonly id: { readonly path: readonly string[] }
      readonly status: string
      readonly location?: { readonly line: number; readonly column: number }
      /** Jest's `numPassingAsserts`, when the golden has it. */
      readonly passingAssertions?: number
    }[]
  }[]
  readonly observed?: {
    readonly exitCode?: number | null
    readonly stdout?: string
    readonly stderr?: string
    readonly files?: Readonly<Record<string, string | null>>
    /** The parsed `json:` captures, as the recorder's `normalizedJson` leaves them. */
    readonly json?: Readonly<Record<string, Json | null>>
    readonly transcript?: string
  }
  /** The lines the fixture's test file traced (`trace(step)`), in order. */
  readonly trace?: readonly string[]
}

export interface RecordedFixture {
  readonly id: string
  readonly dir: string
  readonly manifest: RecordedManifest
  readonly golden: RecordedGolden
}

/** The golden's tests as `<file>::<title>` to Jest's status word, as `provinoRun` keys them. */
export function recordedStatuses(golden: RecordedGolden): Map<string, string> {
  const word: Readonly<Record<string, string>> = { skipped: 'pending' }
  const statuses = new Map<string, string>()
  for (const file of golden.files) {
    for (const test of file.tests ?? []) {
      statuses.set(`${file.file}::${test.id.path.join(' ')}`, word[test.status] ?? test.status)
    }
  }
  return statuses
}

export async function loadFixture(id: string): Promise<RecordedFixture> {
  const dir = join(FIXTURES, id)
  return {
    id,
    dir,
    manifest: JSON.parse(await readFile(join(dir, 'fixture.json'), 'utf8')) as RecordedManifest,
    golden: JSON.parse(
      await readFile(join(dir, '__goldens__', 'jest.json'), 'utf8'),
    ) as RecordedGolden,
  }
}

/** The recorder's own base for a Jest config (`internal/runner-config.ts`), minus what only it needs. */
const RECORDER_BASE = {
  testMatch: ['<rootDir>/**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/__goldens__/', '\\.vitest\\.test\\.ts$'],
  // Jest writes each test's `location` into the results the goldens capture only with this on.
  testLocationInResults: true,
}

/** A copy of the recorder's `jestMockCleanupOptions`: only the keys the fixture sets. */
function mockCleanupOptions(
  cleanup: RecordedManifest['mockCleanup'],
): Readonly<Record<string, boolean>> {
  const options: Record<string, boolean> = {}
  if (cleanup?.clear !== undefined) options.clearMocks = cleanup.clear
  if (cleanup?.reset !== undefined) options.resetMocks = cleanup.reset
  if (cleanup?.restore !== undefined) options.restoreMocks = cleanup.restore
  return options
}

export interface Materialized {
  /** The project's real path (the golden's `<root>`). */
  readonly root: string
  readonly dispose: () => Promise<void>
}

/**
 * Writes the fixture as the recorder does: its directory (without the manifest and the goldens),
 * then the `files` tree, and a `jest.config.json` with the recorder's base and the overlay. A key
 * in the overlay replaces the base's, which is what the recorder's overlay does for these
 * fixtures (arrays replace; none has a nested object), then `config`'s keys, for a test that runs the
 * same project under a key the recorder owns (a `transform`). `parent` is where the project goes (default
 * the temp directory); a fixture that names packages in its config needs one under a package
 * that installs them.
 */
export async function materialize(
  fixture: RecordedFixture,
  options: { readonly parent?: string; readonly config?: Readonly<Record<string, unknown>> } = {},
): Promise<Materialized> {
  const parent = options.parent ?? tmpdir()
  await mkdir(parent, { recursive: true })
  const root = await realpath(await mkdtemp(join(parent, 'provino-recorded-')))
  await cp(fixture.dir, root, {
    recursive: true,
    filter: (source) => !/(^|\/)(fixture\.json|__goldens__)$/.test(source),
  })
  for (const [path, text] of Object.entries(fixture.manifest.files?.jest ?? {})) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  for (const [name, files] of Object.entries(fixture.manifest.packages ?? {})) {
    for (const [path, text] of Object.entries(files)) {
      const target = join(root, 'node_modules', name, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, text)
    }
  }
  if (fixture.manifest.run?.exact === true) await assertNoOtherJestConfig(root, fixture.id)
  const config = {
    rootDir: root,
    ...RECORDER_BASE,
    ...mockCleanupOptions(fixture.manifest.mockCleanup),
    ...fixture.manifest.config?.jest,
    ...options.config,
  }
  await writeFile(join(root, 'jest.config.json'), JSON.stringify(config, null, 2))
  return { root, dispose: () => rm(root, { recursive: true, force: true }) }
}

/** `text` with the project's path as the recorder writes it. */
export function underRoot(text: string, root: string): string {
  return text.replaceAll(root, '<root>')
}

/**
 * A copy of the harness's `isJestConfigFile` and the recorder's check: under `run.exact` Jest finds
 * the recorder's `jest.config.json` from the root, so a `jest.config.*` or a `package.json` with a
 * `jest` key of the fixture's own would be overwritten or make Jest report several configs.
 */
async function assertNoOtherJestConfig(root: string, id: string): Promise<void> {
  for (const entry of await readdir(root)) {
    let other = /^jest\.config\.[^/]+$/.test(entry)
    if (entry === 'package.json') {
      try {
        const parsed: unknown = JSON.parse(await readFile(join(root, entry), 'utf8'))
        other = typeof parsed === 'object' && parsed !== null && 'jest' in parsed
      } catch {
        other = false
      }
    }
    if (other) {
      await rm(root, { recursive: true, force: true })
      throw new Error(
        `${id}: "run" is "exact", so the recorder's jest.config.json is the project's Jest config, but the fixture has "${entry}", another one`,
      )
    }
  }
}
