// Runs one `snapshot/*` fixture end to end through `provino/node`'s `run()` and a forked worker
// (B17b, T7.9 and T7.10; DECISIONS S4: a dev package runs Provino only through `provino/node` or
// the bin). The fixture is copied to a temp directory, the runner's own stored files are written
// beside it, and the run is told what the recorded run was told: CI or not, `-u`, a name pattern,
// the update variable. What comes back is the exit code, the normalized run and the files the
// golden captured.
//
// Provino has the Jest dialect only, so the `vitest` profile is the Jest dialect with Vitest's
// `snapshot` slice layered over it (header, joins, obsolete rules, error body, format, printer):
// the keys that decide what a `.snap` holds. Files that call `vi` can't run and are not part of it.
// The `native` profile (B28) is a project with no dialect (`globals: true`), whose snapshot slice is
// `nativeSnapshotPolicy`'s, held to the Jest recording: its files, flags and golden are Jest's.
import { mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import { jestDialect, jestPolicy } from '@provino/dialect-jest/internal/dialect'
import { vitestPolicy } from '@provino/dialect-vitest'
import type { Dialect, JsonValue, NormalizedRun } from '@provino/types'
import { run } from 'provino/node'
import { type Fixture, type FixtureRunner, testFilesFor } from '../fixture.ts'
import { parseNormalizedRun } from '../parse-normalized-run.ts'
import { copyFixture, writeRunnerFiles } from '../record.ts'

/** The profiles the corpus runs under: one per recorded runner, and `native` (B28). */
export type SnapshotProfile = FixtureRunner | 'native'

/** The profiles, in the order the check runs them. */
export const SNAPSHOT_PROFILES: readonly SnapshotProfile[] = ['jest', 'vitest', 'native']

/** The runner whose recording a profile is held to: `native` is held to Jest's. */
export function recordedRunner(profile: SnapshotProfile): FixtureRunner {
  return profile === 'native' ? 'jest' : profile
}

/** The test files Provino can run for a profile: the runner's own, less the ones that call `vi`. */
export function runnableFiles(fixture: Fixture, profile: SnapshotProfile): readonly string[] {
  return testFilesFor(fixture.files, recordedRunner(profile)).filter(
    (file) => !path.posix.basename(file).endsWith('.vitest.test.ts'),
  )
}

/** What an end-to-end run reports. */
export interface SnapshotEndToEnd {
  readonly exitCode: number
  readonly normalized: NormalizedRun
  /** The files the golden captured, as the run left them (`null`: not there). */
  readonly files: Readonly<Record<string, string | null>>
  /** What the run wrote to stderr: Provino's own errors. */
  readonly stderr: string
  /**
   * The captured files there before the run that it wrote, removed or gave another mtime (each is
   * dated in the past first, so a write shows even when it is quick).
   */
  readonly touched: readonly string[]
}

/** The time each existing file in `files` is set to before a run: long past, so a write moves it. */
const PAST = new Date('2001-01-01T00:00:00Z')

/** A sink that keeps what it is given. */
function collector(): { readonly stream: Writable; text(): string } {
  const chunks: string[] = []
  return {
    stream: new Writable({
      write(chunk: unknown, _encoding, done) {
        chunks.push(String(chunk))
        done()
      },
    }),
    text: () => chunks.join(''),
  }
}

/** The flags the recorded run was given, as `run()` options. */
function optionsOf(fixture: Fixture, profile: SnapshotProfile) {
  const argv = fixture.manifest.run?.argv?.[recordedRunner(profile)] ?? []
  // A flag this runner doesn't map would run differently from the recording, silently.
  const pattern = argv.indexOf('-t')
  argv.forEach((token, index) => {
    const patternValue = pattern !== -1 && index === pattern + 1
    // `--ci` is the recorder's own flag again: the run is CI unless the fixture clears it.
    if (!patternValue && !['--ci', '--ci=false', '-u', '-t'].includes(token)) {
      throw new Error(`${fixture.id}: the corpus runner doesn't map the argument "${token}"`)
    }
  })
  const env = fixture.manifest.env ?? {}
  // The recorder runs with `CI=1`; a fixture clears it, and Jest also takes `--ci=false`.
  const ci = env.CI !== '' && !argv.includes('--ci=false')
  return {
    ci,
    update: argv.includes('-u'),
    pattern: pattern === -1 ? undefined : argv[pattern + 1],
    // The variables other than CI, which `run()` reads from the process.
    env: Object.entries(env).filter(
      (entry): entry is [string, string] => entry[0] !== 'CI' && entry[1] !== null,
    ),
  }
}

/** The config's snapshot keys for a profile, from the fixture's overlay. */
function configuredSnapshot(fixture: Fixture, profile: SnapshotProfile) {
  const overlay = fixture.manifest.config?.[recordedRunner(profile)] as
    | Record<string, unknown>
    | undefined
  const section =
    (profile === 'vitest' ? (overlay?.test as Record<string, unknown>) : overlay) ?? {}
  const serializers = Array.isArray(section.snapshotSerializers)
    ? (section.snapshotSerializers as string[])
    : []
  const format =
    typeof section.snapshotFormat === 'object' && section.snapshotFormat !== null
      ? (section.snapshotFormat as Record<string, unknown>)
      : undefined
  return { serializers, format }
}

/**
 * Runs the fixture's runnable test files for `profile` through `run()`: one forked worker, the
 * normalized-json reporter, no results cache. `signal` stops the run (its worker is killed) before
 * the caller's deadline. `captured` names the files to read back (the golden's).
 */
export async function runSnapshotEndToEnd(
  fixture: Fixture,
  profile: SnapshotProfile,
  captured: readonly string[],
  signal: AbortSignal,
): Promise<SnapshotEndToEnd> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'provino-snapshot-e2e-')))
  const options = optionsOf(fixture, profile)
  const previous = options.env.map(([name]) => [name, process.env[name]] as const)
  try {
    await copyFixture(fixture, root)
    await writeRunnerFiles(fixture, recordedRunner(profile), root)
    if (profile === 'native') await mapJestApiToNative(root, runnableFiles(fixture, profile))

    const { serializers, format } = configuredSnapshot(fixture, profile)
    const require = createRequire(import.meta.url)
    const serializerPaths = serializers.map((name) => require.resolve(name))
    const config = path.join(root, 'provino.config.mjs')
    await writeConfig(config, {
      include: runnableFiles(fixture, profile),
      profile,
      serializers: serializerPaths,
      format,
    })

    const before = new Map<string, number>()
    for (const file of captured) {
      const absolute = path.join(root, file)
      if ((await readIfThere(absolute)) === null) continue
      await utimes(absolute, PAST, PAST)
      before.set(file, (await stat(absolute)).mtimeMs)
    }

    const outputFile = path.join(root, 'normalized.json')
    const stdout = collector()
    const stderr = collector()
    for (const [name, value] of options.env) process.env[name] = value
    const { exitCode } = await run({
      config,
      cwd: root,
      pool: 'forks',
      maxWorkers: 1,
      cache: false,
      ci: options.ci,
      ...(profile === 'native'
        ? {}
        : { dialects: [snapshotDialect({ profile, serializers: serializerPaths, format })] }),
      ...(options.update ? { updateSnapshot: true } : {}),
      ...(options.pattern === undefined ? {} : { testNamePattern: options.pattern }),
      reporters: [['normalized-json', { outputFile }]],
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal,
    })
    signal.throwIfAborted()
    const normalized = parseNormalizedRun(await readFile(outputFile, 'utf8'), outputFile)
    const files: Record<string, string | null> = {}
    for (const file of captured) files[file] = await readIfThere(path.join(root, file))
    const touched: string[] = []
    for (const [file, mtime] of before) {
      const after = files[file] === null ? undefined : (await stat(path.join(root, file))).mtimeMs
      if (after !== mtime) touched.push(file)
    }
    return { exitCode, normalized, files, stderr: stderr.text(), touched }
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) Reflect.deleteProperty(process.env, name)
      else process.env[name] = value
    }
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * Maps the Jest API a recorded test file calls to the native API's names, as moving a suite does:
 * `jest.fn` is `fn` and `jest.spyOn` is `spyOn`. They are read off `globalThis`, so a local named
 * `fn` in the test (as in `const fn = jest.fn()`) doesn't shadow them.
 */
async function mapJestApiToNative(root: string, files: readonly string[]): Promise<void> {
  for (const file of files) {
    const absolute = path.join(root, file)
    const source = await readFile(absolute, 'utf8')
    const mapped = source.replaceAll(/\bjest\.(fn|spyOn)\b/g, 'globalThis.$1')
    if (mapped !== source) await writeFile(absolute, mapped)
  }
}

async function readIfThere(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/**
 * Writes the config: under `native` a project with no dialect; else one naming `dialect: 'jest'`.
 * The Jest dialect's value, with Vitest's snapshot slice over it for the `vitest` profile and the
 * fixture's serializers and format over that, is built by `snapshotDialect` and given to `run()`.
 */
async function writeConfig(
  file: string,
  input: {
    readonly include: readonly string[]
    readonly profile: SnapshotProfile
    readonly serializers: readonly string[]
    readonly format: Record<string, unknown> | undefined
  },
): Promise<void> {
  if (input.profile === 'native') {
    // No dialect: the native runtime's table, globals and snapshot slice. A native config has no
    // serializers or format key, so a fixture that sets one is not run here (`NATIVE_EXCLUDED`).
    if (input.serializers.length > 0 || input.format !== undefined) {
      throw new Error(
        `the native profile can't carry a fixture's snapshotSerializers or snapshotFormat`,
      )
    }
    await writeFile(
      file,
      `export default { globals: true, include: ${JSON.stringify(input.include)} }\n`,
    )
    return
  }
  await writeFile(
    file,
    `export default { dialect: 'jest', include: ${JSON.stringify(input.include)} }\n`,
  )
}

/** The Jest dialect with the profile's snapshot slice, the fixture's serializers and its format. */
function snapshotDialect(input: {
  readonly profile: SnapshotProfile
  readonly serializers: readonly string[]
  readonly format: Record<string, unknown> | undefined
}): Dialect {
  const base = (input.profile === 'vitest' ? vitestPolicy : jestPolicy).snapshot
  if (base === undefined) throw new Error(`the ${input.profile} policy has no snapshot slice`)
  const { escapeString, printBasicPrototype, ...extra } = input.format ?? {}
  const format = {
    ...base.format,
    ...(typeof escapeString === 'boolean' ? { escapeString } : {}),
    ...(typeof printBasicPrototype === 'boolean' ? { printBasicPrototype } : {}),
    // The fixture's own JSON: what the generated config used to carry as a literal.
    extra: JSON.parse(JSON.stringify(extra)) as Readonly<Record<string, JsonValue>>,
  }
  return {
    ...jestDialect,
    policy: { ...jestPolicy, snapshot: { ...base, serializers: input.serializers, format } },
  }
}
