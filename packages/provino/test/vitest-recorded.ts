// B25g: a `cli/vitest-*` black-box fixture written out as the recorder writes it for Vitest 5.0.5
// (`packages/harness/src/internal/runner-config.ts` `vitestConfigSource`, minus the trace setup),
// and `provino vitest` run on it through the bin, in the recorder's environment.
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import {
  FIXTURES,
  type RecordedManifest,
  sortedByProject,
  sortedByProjectJson,
  underRoot,
} from './recorded.ts'
import { outputFree, type Spawned, spawnCli, withoutNodeNoise } from './support.ts'

/** The parts of a `fixture.json` a Vitest replay reads. */
export interface VitestManifest {
  /** A `null` removes the variable, as the recorder's `runnerEnv` does. */
  readonly env?: Readonly<Record<string, string | null>>
  /** Packages the recorder installs into the work directory's `node_modules/`, file by file. */
  readonly packages?: Readonly<Record<string, Readonly<Record<string, string>>>>
  readonly files?: { readonly vitest?: Readonly<Record<string, string>> }
  readonly config?: { readonly vitest?: { readonly test?: Readonly<Record<string, unknown>> } }
  readonly run?: {
    readonly command?: 'list'
    readonly argv?: { readonly vitest?: readonly string[] }
    readonly keepLines?: string
    readonly sortStdout?: 'project' | 'project-json'
  }
}

/** The parts of a Vitest golden a replay compares. */
export interface VitestGolden {
  /** Each file the run reported, relative to the root, with its status and its tests. */
  readonly files?: readonly {
    readonly file: string
    readonly status: string
    readonly fileError?: { readonly message: string }
    readonly tests?: readonly {
      readonly id: { readonly path: readonly string[] }
      readonly status: string
    }[]
  }[]
  readonly success?: boolean
  readonly observed?: {
    readonly exitCode?: number
    readonly stdout?: string
    readonly stderr?: string
    readonly json?: Readonly<Record<string, unknown>>
    readonly files?: Readonly<Record<string, string | null>>
  }
}

export interface VitestFixture {
  readonly id: string
  readonly dir: string
  readonly manifest: VitestManifest
  readonly golden: VitestGolden
}

export async function loadVitestFixture(id: string): Promise<VitestFixture> {
  const dir = join(FIXTURES, id)
  return {
    id,
    dir,
    manifest: JSON.parse(await readFile(join(dir, 'fixture.json'), 'utf8')) as VitestManifest,
    golden: JSON.parse(
      await readFile(join(dir, '__goldens__', 'vitest.json'), 'utf8'),
    ) as VitestGolden,
  }
}

/** The fixture's files, its `files.vitest`, its `packages` and a `vitest.config.ts` with the recorder's base. */
export async function materializeVitest(
  fixture: VitestFixture,
): Promise<{ readonly root: string; readonly dispose: () => Promise<void> }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'provino-vitest-recorded-')))
  await cp(fixture.dir, root, {
    recursive: true,
    filter: (source) => !/(^|\/)(fixture\.json|__goldens__)$/.test(source),
  })
  for (const [path, text] of Object.entries(fixture.manifest.files?.vitest ?? {})) {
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
  const config = {
    root,
    test: {
      globals: true,
      includeTaskLocation: true,
      include: ['**/*.test.ts'],
      exclude: ['**/node_modules/**', '**/__goldens__/**', '**/*.jest.test.ts'],
      ...fixture.manifest.config?.vitest?.test,
    },
  }
  await writeFile(
    join(root, 'vitest.config.ts'),
    `export default ${JSON.stringify(config, null, 2)}\n`,
  )
  await writeFile(join(root, 'package.json'), '{ "type": "module" }\n')
  return { root, dispose: () => rm(root, { recursive: true, force: true }) }
}

/**
 * `provino vitest <command> <argv>` in the root (`run`, or the manifest's `run.command`: `list`),
 * under the recorder's `CI=1`, `TZ=UTC` and `NO_COLOR=1` and the fixture's `env` (a `null`
 * removing the variable).
 */
export function provinoVitest(
  fixture: VitestFixture,
  root: string,
  extra: readonly string[] = [],
): Promise<Spawned> {
  const command = fixture.manifest.run?.command ?? 'run'
  const entries = Object.entries(fixture.manifest.env ?? {})
  const baseEnv = outputFree()
  for (const [name, value] of entries) if (value === null) delete baseEnv[name]
  const set: Record<string, string> = {}
  for (const [name, value] of entries) if (value !== null) set[name] = value
  return spawnCli(['vitest', command, ...(fixture.manifest.run?.argv?.vitest ?? []), ...extra], {
    cwd: root,
    baseEnv,
    env: { CI: '1', TZ: 'UTC', NO_COLOR: '1', ...set },
  })
}

/** `provinoVitest`, held to the golden's exit code and its kept stderr (`keepLines`). */
export async function recordedRun(
  fixture: VitestFixture,
  root: string,
  extra: readonly string[] = [],
): Promise<Spawned> {
  const ended = await provinoVitest(fixture, root, extra)
  const expected = fixture.golden.observed
  assert.equal(ended.code, expected?.exitCode, ended.stderr)
  // Only a stream the recording captured is held to it.
  if (expected?.stderr !== undefined) {
    assert.equal(
      keptLines(fixture, underRoot(withoutNodeNoise(ended.stderr), root)),
      expected.stderr,
    )
  }
  return ended
}

/** `recordedRun` with the json reporter writing to `output`: the file's documents' files, as the golden lists them. */
export async function reportedRun(
  fixture: VitestFixture,
  root: string,
  output: string,
  extra: readonly string[] = [],
): Promise<string | null> {
  await recordedRun(fixture, root, ['--reporter=json', `--outputFile=${output}`, ...extra])
  return readFile(join(root, output), 'utf8').catch(() => null)
}

/** The fixture's `run`, as `recordedStream` and `recordedFile` read it. */
export function fixtureRun(fixture: VitestFixture): RecordedManifest['run'] {
  return (fixture.manifest as unknown as RecordedManifest).run
}

/** The work directory's `.harness-out/`, where a fixture's reporters write. */
export async function prepareOut(root: string): Promise<void> {
  await mkdir(join(root, '.harness-out'), { recursive: true })
}

/** A stream cut to the fixture's `keepLines`, as the golden records it. */
export function keptLines(fixture: VitestFixture, text: string): string {
  const pattern = fixture.manifest.run?.keepLines
  const keep = pattern === undefined ? undefined : new RegExp(pattern)
  const lines = text
    .split('\n')
    .filter((line) => line !== '' && (keep === undefined || keep.test(line)))
  // `sortStdout`, as the recorder applies it: the order of Vitest's projects is not fixed.
  const mode = fixture.manifest.run?.sortStdout
  if (mode === 'project') return sortedByProject(lines).join('\n')
  if (mode === 'project-json') return sortedByProjectJson(lines).join('\n')
  return lines.join('\n')
}

/** `fn` over the fixture written out to a fresh directory, removed afterwards. */
export async function withVitestFixture<T>(
  id: string,
  fn: (fixture: VitestFixture, root: string) => Promise<T>,
): Promise<T> {
  const fixture = await loadVitestFixture(id)
  const project = await materializeVitest(fixture)
  try {
    return await fn(fixture, project.root)
  } finally {
    await project.dispose()
  }
}

/** Each file a `--reporter=json` document reports, relative to `root`, with its status, sorted. */
export async function reportedFiles(
  root: string,
  output: string,
): Promise<readonly { readonly file: string; readonly status: string }[]> {
  const json = JSON.parse(await readFile(join(root, output), 'utf8')) as {
    readonly testResults: readonly { readonly name: string; readonly status: string }[]
  }
  return json.testResults
    .map((result) => ({ file: relative(root, result.name), status: result.status }))
    .sort((a, b) => a.file.localeCompare(b.file))
}
