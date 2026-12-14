// A corpus for the kill-check's tests: every R6 repository installed, a probe that holds, a packed
// candidate, an R6 read and a held tree per suite, all made up. Nothing runs and no sandbox is
// applied; the timed runs go to the test's fake `exec`.
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ParityReport } from '@provino/harness'
import {
  type CandidateInstall,
  type CorpusRepo,
  type CorpusSubject,
  type HeldCommand,
  type HeldTree,
  type JestProjectDirs,
  notInstalledMessage,
} from '@provino/harness/corpus'
import type { CorpusHost } from '../corpus-suite.ts'
import { BenchError } from '../errors.ts'
import type { ExecOutcome, ExecRequest } from '../exec.ts'

/**
 * What a fake corpus did, in order: `probe`, `candidate`, `read <suite>`, `hold <suite>`,
 * `projects <suite>` and `release <suite>`. A release removes the held tree's directory.
 * @internal
 */
export interface FakeCorpus extends CorpusHost {
  readonly events: string[]
  /** The process groups the timed runs wrote into each held tree's lock, by suite. */
  readonly groups: Map<string, number[]>
}

/**
 * The packed candidate a fake corpus installs.
 * @internal
 */
export const FAKE_CANDIDATE: CandidateInstall = {
  dir: '/corpus/_provino/k1',
  version: '0.1.0-rc.9',
  key: 'k1',
  reused: true,
}

/**
 * A parity report of `matched` of `compared` tests with the same status.
 * @internal
 */
export function fakeReport(
  matched: number,
  compared: number,
  referenceTests: number = compared,
): ParityReport {
  const identity = { runnerVersion: '1', suite: 's' }
  return {
    reference: { ...identity, runner: 'jest' },
    candidate: { ...identity, runner: 'provino:jest' },
    messageMode: 'exact',
    statusParity: compared === 0 ? 1 : matched / compared,
    messageParity: 1,
    snapshotByteParity: 1,
    suitePass: matched === compared,
    counts: {
      referenceTests,
      comparedTests: compared,
      excluded: referenceTests - compared,
      flaky: 0,
      candidateOnlyTests: 0,
      statusMatched: matched,
      failedInBoth: 0,
      messageMatched: 0,
      snapshotFiles: 0,
      snapshotMatched: 0,
      files: 1,
      filesMatched: 1,
      assertionCountsSkipped: 0,
      messagesSkipped: 0,
      consoleLinesLeftOut: 0,
      fileStatusFlaky: 0,
    },
    assertionCountsCompared: true,
    diffs: [],
    excluded: [],
    expiredExclusions: [],
  }
}

/**
 * Where a fake corpus suite's held tree is: its runner's working directory, the cache directory
 * its one project reports and the held tree's run directory.
 * @internal
 */
export function fakeTree(
  dir: string,
  name: string,
): { readonly cwd: string; readonly jestCache: string; readonly runDir: string } {
  return {
    cwd: join(dir, 'corpus', name, 'runs', name, 'tree'),
    jestCache: join(dir, 'corpus-tmp', name, 'jest_1'),
    runDir: join(dir, 'corpus', name, 'runs', name, 'bench'),
  }
}

/**
 * A held command `/node <nodeArgs> <bin> <args>` with no wrap.
 * @internal
 */
export function fakeCommand(bin: string, args: readonly string[], version: string): HeldCommand {
  const argvOf = (node: readonly string[], own: readonly string[]) => [
    '/node',
    ...node,
    bin,
    ...own,
  ]
  return {
    argv: argvOf([], args),
    nodeArgs: [],
    bin,
    args,
    version,
    argvWith: (parts) => argvOf(parts.nodeArgs ?? [], parts.args ?? args),
  }
}

/**
 * The first line of a probe's output file, as the probe writes it when it installs.
 * @internal
 */
export const PROBE_HEADER = '{"probe":1,"pid":1}\n'

/**
 * A Jest-format report (`--json`): Jest's keys, one entry per file window.
 * @internal
 */
export function jestReport(
  files: readonly { readonly name: string; readonly start: number; readonly end: number }[],
): string {
  return JSON.stringify({
    startTime: 0,
    success: true,
    wasInterrupted: false,
    numTotalTests: 1,
    snapshot: {},
    testResults: files.map((file) => ({
      name: file.name,
      message: '',
      status: 'passed',
      startTime: file.start,
      endTime: file.end,
      assertionResults: [],
    })),
  })
}

/**
 * The path a command line's `--outputFile=` names.
 * @internal
 */
export function outputFileOf(argv: readonly string[]): string | undefined {
  const flag = '--outputFile='
  return argv.find((arg) => arg.startsWith(flag))?.slice(flag.length)
}

/**
 * Plays a floor run: writes what the probe and the runner would into the directories the request
 * names, one test file with one real timer in it (10 ms for Jest, 12 ms for any other runner).
 * @internal
 */
export async function writeFloorRun(request: ExecRequest): Promise<void> {
  const out = request.env.PROVINO_BENCH_FLOOR_OUT
  const outputFile = outputFileOf(request.argv)
  if (out === undefined || outputFile === undefined) return
  const wait = out.endsWith('/jest') ? 10 : 12
  await writeFile(
    join(out, 'events.jsonl'),
    `${PROBE_HEADER}${JSON.stringify({ k: 't', o: 1000, s: 1000, e: 1000 + wait })}\n`,
  )
  await writeFile(
    outputFile,
    jestReport([{ name: join(request.cwd, 'src', 'slow.test.ts'), start: 990, end: 1500 }]),
  )
}

/**
 * A fake exec's answer to a floor run (the request sets `PROVINO_BENCH_FLOOR_OUT`): the request is
 * pushed on `floorCalls`, the probe's and the runner's files are written, and the outcome has
 * `exitCode`. `undefined` for any other request, which is a timed run.
 * @internal
 */
export async function floorExec(
  request: ExecRequest,
  floorCalls: ExecRequest[],
  exitCode = 0,
): Promise<ExecOutcome | undefined> {
  if (request.env.PROVINO_BENCH_FLOOR_OUT === undefined) return undefined
  floorCalls.push(request)
  await writeFloorRun(request)
  return { exitCode, wallMs: 1 }
}

/**
 * A fake corpus under `dir`. Each option replaces one answer; by default everything works and the
 * read is 100 of 100 tests.
 * @internal
 */
export function fakeCorpusHost(
  dir: string,
  options: {
    readonly installed?: (name: string) => boolean
    readonly probe?: () => Promise<readonly string[]>
    readonly candidate?: () => Promise<CandidateInstall>
    readonly read?: (name: string) => Promise<ParityReport>
    /** The exit code of the candidate run the read kept. Default 0. */
    readonly candidateExit?: (name: string) => number | null
    /** That run's test counts. Default 100 total, none failed. */
    readonly candidateTests?: (name: string) => { readonly total: number; readonly failed: number }
    /** Called as a tree is held: throw to fail the hold. */
    readonly hold?: (name: string) => void
    readonly projects?: (name: string) => readonly JestProjectDirs[]
    /** The subject's own run timeout. Default: one minute. */
    readonly timeoutMs?: number
  } = {},
): FakeCorpus {
  const events: string[] = []
  const groups = new Map<string, number[]>()
  const subject = (name: string): CorpusSubject => ({
    id: name,
    cwd: '.',
    runner: 'jest',
    runnerVersion: '30.2.0',
    config: ['jest.config.js'],
    argv: ['--ci'],
    env: {},
    r6: true,
  })
  const repo = (name: string): CorpusRepo => ({
    id: name,
    repo: `owner/${name}`,
    f5Sha: 'abcdef0',
    sha: `abcdef0${'1'.repeat(33)}`,
    commitDate: '2026-10-30T00:00:00Z',
    tarballSha256: '0'.repeat(64),
    licence: 'MIT',
    pilot: true,
    install: { name: 'pnpm', version: '12.0.0', lockfile: 'pnpm-lock.yaml' },
    testScript: 'jest',
    subjects: [subject(name)],
  })
  return {
    events,
    groups,
    subject: async (name) => ({ repo: repo(name), subject: subject(name) }),
    requireInstalled: async (entry) => {
      if (!(options.installed?.(entry.id) ?? true)) {
        throw new BenchError('BENCH_INVALID_SPEC', notInstalledMessage(entry))
      }
    },
    probe: async () => {
      events.push('probe')
      return (await options.probe?.()) ?? ['the sandbox holds']
    },
    prepareCandidate: async () => {
      events.push('candidate')
      return (await options.candidate?.()) ?? FAKE_CANDIDATE
    },
    readCandidate: async (entry) => {
      events.push(`read ${entry.id}`)
      const report = (await options.read?.(entry.id)) ?? fakeReport(100, 100)
      return {
        report,
        reportPath: '/parity.json',
        line: `read ${entry.id}`,
        warnings: [],
        ran: false,
        exitCode: options.candidateExit === undefined ? 0 : options.candidateExit(entry.id),
        tests: options.candidateTests?.(entry.id) ?? { total: 100, failed: 0 },
      }
    },
    hold: async (entry, _subject, candidate): Promise<HeldTree> => {
      const name = entry.id
      events.push(`hold ${name}`)
      options.hold?.(name)
      const { cwd, jestCache, runDir } = fakeTree(dir, name)
      const jestBin = join(cwd, 'node_modules', 'jest', 'bin', 'jest.js')
      return {
        subject: name,
        tree: cwd,
        cwd,
        runDir,
        env: { PATH: '/bin', TMPDIR: join(dir, 'corpus-tmp', name) },
        timeoutMs: options.timeoutMs ?? 60_000,
        cloneMs: 1,
        prepareMs: 2,
        jest: fakeCommand(jestBin, ['--ci'], '30.2.0'),
        ...(candidate === undefined
          ? {}
          : {
              provino: fakeCommand(
                join(candidate.dir, 'node_modules/provino/dist/cli.js'),
                ['jest', '--ci'],
                candidate.version,
              ),
            }),
        recordGroup: (pgid) => {
          groups.set(name, [...(groups.get(name) ?? []), pgid])
        },
        jestProjects: async () => {
          events.push(`projects ${name}`)
          return options.projects?.(name) ?? [{ rootDir: cwd, cacheDirectory: jestCache }]
        },
        release: async () => {
          events.push(`release ${name}`)
          // As the real hold: the clone is removed (the run directory stays).
          await rm(cwd, { recursive: true, force: true })
        },
      }
    },
  }
}
