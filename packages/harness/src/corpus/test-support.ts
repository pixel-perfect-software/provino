// Fakes for the corpus tests: a repository entry, a `CorpusDeps` that answers by command name, and
// a tarball built with the real `tar`. Nothing here reaches the network or starts a runner.
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ExclusionRule } from '../diff.ts'
import type { ProcessOptions, ProcessResult } from '../run-process.ts'
import type { CorpusDeps } from './deps.ts'
import type { CorpusRepo, CorpusSubject } from './manifest.ts'
import type { RunMeta } from './run.ts'
import { CONTAINER_ENV, type IsolationHost } from './sandbox.ts'

/** A subject that runs Jest in the repository root. */
export function makeSubject(overrides: Partial<CorpusSubject> = {}): CorpusSubject {
  return {
    id: 'demo',
    cwd: '.',
    runner: 'jest',
    runnerVersion: '30.5.2',
    config: ['jest.config.js'],
    argv: ['--ci'],
    env: {},
    r6: false,
    ...overrides,
  }
}

/** A finished run's `meta.json`: reference run 1 of the `demo` subject, one passing test. */
export function makeRunMeta(overrides: Partial<RunMeta> = {}): RunMeta {
  return {
    repo: 'demo',
    subject: 'demo',
    n: 1,
    startedAt: '2026-11-12T10:00:00.000Z',
    runner: 'jest',
    runnerVersion: '30.5.2',
    cloneMs: 1,
    prepareMs: 1,
    runMs: 1,
    exitCode: 0,
    tests: 1,
    files: 1,
    statuses: { passed: 1 },
    fired: [],
    sidecar: { files: 0, withConsole: 0, missing: [] },
    ...overrides,
  }
}

/** An exclusion rule for status diffs, with a date far enough out for a test to keep it live. */
export function makeRule(overrides: Partial<ExclusionRule> = {}): ExclusionRule {
  return {
    id: 'div/rule',
    reason: 'a known difference',
    kinds: ['status'],
    expires: '2026-12-01',
    ...overrides,
  }
}

/** A pinned repository entry. */
export function makeRepo(overrides: Partial<CorpusRepo> = {}): CorpusRepo {
  return {
    id: 'demo',
    repo: 'owner/demo',
    f5Sha: 'abcdef0',
    sha: `abcdef0${'1'.repeat(33)}`,
    commitDate: '2026-10-30T00:00:00Z',
    tarballSha256: '0'.repeat(64),
    licence: 'MIT',
    pilot: true,
    install: { name: 'npm', version: '11.19.1', lockfile: 'package-lock.json' },
    testScript: 'jest',
    subjects: [makeSubject()],
    ...overrides,
  }
}

/** A finished process, as `runProcess` reports one. */
export function finished(
  exitCode: number | null,
  stdout = '',
  stderr = '',
  extra: Partial<ProcessResult> = {},
): ProcessResult {
  return {
    exitCode,
    signal: null,
    output: `${stdout}${stderr}`,
    timedOut: false,
    wallMs: 1,
    problems: [],
    streams: { stdout, stderr },
    ...extra,
  }
}

/** The path `fakeDeps` gives for corepack. */
export const FAKE_COREPACK = '/home/me/.local/share/mise/installs/npm-corepack/0.36.0/bin/corepack'

/** One command a fake saw. */
export interface Call {
  readonly command: string
  readonly args: readonly string[]
  readonly options: ProcessOptions
}

/**
 * A `CorpusDeps` that records every call and answers through `handler`; a handler that returns
 * `undefined` falls through to `fallback` (default: exit 0, no output).
 */
export function fakeDeps(
  handler: (call: Call) => ProcessResult | Promise<ProcessResult | undefined> | undefined,
  fallback?: CorpusDeps,
): CorpusDeps & { readonly calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    resolveCorepack: async () => FAKE_COREPACK,
    run: async (command, args, options) => {
      const call = { command, args, options }
      calls.push(call)
      const answer = await handler(call)
      if (answer !== undefined) return answer
      return fallback === undefined ? finished(0) : fallback.run(command, args, options)
    },
  }
}

/** A fresh directory under the system temp directory. */
export async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), `provino-corpus-${prefix}-`))
}

/** Writes `files` (path to text) under `dir`. */
export async function writeTree(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(dir, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text)
  }
}

/**
 * A `.tar.gz` of `files` under one top directory (`<repo>-<sha>/`, as codeload serves), made with
 * the system `tar`. Returns the tarball's path.
 */
export async function makeTarball(
  dir: string,
  files: Record<string, string>,
  top = 'demo-abcdef0',
): Promise<string> {
  const tree = path.join(dir, 'tarball-tree')
  await writeTree(path.join(tree, top), files)
  const tarball = path.join(dir, 'fixture.tar.gz')
  const result = spawnSync('tar', ['-czf', tarball, '-C', tree, top], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`tar failed: ${result.stderr}`)
  return tarball
}

/** The run numbers `listRuns` gives for `runs` finished runs: 1, 2, 3, ... */
export function numbersFor(runs: readonly unknown[]): number[] {
  return runs.map((_, index) => index + 1)
}

/** What a gate report is told about the corpus (33 repositories, 8 of them the pilot). */
export const CORPUS = { repositories: 33, pilot: 8 } as const

/** The host a macOS run judges: the corpus is sandboxed by Seatbelt whatever machine runs the test. */
export const SEATBELT_HOST: IsolationHost = { platform: 'darwin' }

/** The host inside the Linux bench container, which is the sandbox itself. */
export const CONTAINER_HOST: IsolationHost = { platform: 'linux', env: { [CONTAINER_ENV]: '1' } }
