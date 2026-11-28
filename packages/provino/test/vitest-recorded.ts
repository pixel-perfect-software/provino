// B25g: a `cli/vitest-*` black-box fixture written out as the recorder writes it for Vitest 5.0.5
// (`packages/harness/src/internal/runner-config.ts` `vitestConfigSource`, minus the trace setup),
// and `provino vitest` run on it through the bin, in the recorder's environment.
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { FIXTURES } from './recorded.ts'
import { type Spawned, spawnCli } from './support.ts'

/** The parts of a `fixture.json` a Vitest replay reads. */
export interface VitestManifest {
  readonly env?: Readonly<Record<string, string>>
  /** Packages the recorder installs into the work directory's `node_modules/`, file by file. */
  readonly packages?: Readonly<Record<string, Readonly<Record<string, string>>>>
  readonly files?: { readonly vitest?: Readonly<Record<string, string>> }
  readonly config?: { readonly vitest?: { readonly test?: Readonly<Record<string, unknown>> } }
  readonly run?: {
    readonly command?: 'list'
    readonly argv?: { readonly vitest?: readonly string[] }
    readonly keepLines?: string
  }
}

/** The parts of a Vitest golden a replay compares. */
export interface VitestGolden {
  /** Each file the run reported, relative to the root, with its status and its tests. */
  readonly files?: readonly {
    readonly file: string
    readonly status: string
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

/** `provino vitest run <argv>` in the root, under the recorder's `CI=1`, `TZ=UTC` and `NO_COLOR=1`. */
export function provinoVitest(
  fixture: VitestFixture,
  root: string,
  extra: readonly string[] = [],
): Promise<Spawned> {
  return spawnCli(['vitest', 'run', ...(fixture.manifest.run?.argv?.vitest ?? []), ...extra], {
    cwd: root,
    env: { CI: '1', TZ: 'UTC', NO_COLOR: '1', ...fixture.manifest.env },
  })
}

/**
 * `provino vitest list <argv>` in the root (`run.command: 'list'`: the recorder gives `vitest list` the
 * config and the fixture's own argv alone), under the recorder's environment.
 */
export function provinoVitestList(
  fixture: VitestFixture,
  root: string,
  extra: readonly string[] = [],
): Promise<Spawned> {
  return spawnCli(['vitest', 'list', ...(fixture.manifest.run?.argv?.vitest ?? []), ...extra], {
    cwd: root,
    env: { CI: '1', TZ: 'UTC', NO_COLOR: '1', ...fixture.manifest.env },
  })
}

/** A stream cut to the fixture's `keepLines`, as the golden records it. */
export function keptLines(fixture: VitestFixture, text: string): string {
  const pattern = fixture.manifest.run?.keepLines
  const keep = pattern === undefined ? undefined : new RegExp(pattern)
  return text
    .split('\n')
    .filter((line) => line !== '' && (keep === undefined || keep.test(line)))
    .join('\n')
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
