#!/usr/bin/env node
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { convertCommand } from './commands/convert.ts'
import { corpusCommand } from './commands/corpus.ts'
import { diffCommand } from './commands/diff.ts'
import { processIo } from './commands/io.ts'
import { selfTestCommand } from './commands/self-test.ts'
import { HarnessError } from './errors.ts'
import {
  defaultFixturesRoot,
  type Fixture,
  type FixtureManifest,
  type FixtureProfile,
  findFixtures,
  notCheckedOnNodeReason,
  readFixture,
  resolveFixtureDirs,
} from './fixture.ts'
import {
  type HarnessCommand,
  type PolicyDiffCommand,
  parseCommandLine,
  type RecordCommand,
  USAGE,
} from './internal/cli-args.ts'
import { fixtureSerialReason, type SerialCategory } from './internal/record-plan.ts'
import { type Recording, runRecordings } from './internal/record-pool.ts'
import { findStaleGoldens } from './internal/stale-goldens.ts'
import { formatDialectDiff } from './policy-truth/diff.ts'
import { recordRead } from './record.ts'
import { exitOnSignals } from './spawn-in-group.ts'

// provino-harness policy-diff <jest|vitest> <jest|vitest>: the dialects' differing keys (T1.8).
function policyDiff(command: PolicyDiffCommand): number {
  console.log(formatDialectDiff(command.a, command.b))
  return 0
}

/** As many recordings at once as a machine with a real terminal and file watching stays steady under. */
const DEFAULT_CONCURRENCY = Math.min(4, availableParallelism())

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`

interface RecordJob {
  readonly fixture: Fixture
  readonly profile: FixtureProfile
}

// provino-harness record [--check] [--keep] [--concurrency <n>] [<fixture dir>...]
/** The recorder's own skip line: `checked on Node 24 only (this is 26)`, the corpus tests' wording. */
function skippedWording(manifest: FixtureManifest | undefined, profile: FixtureProfile): string {
  return (manifest && notCheckedOnNodeReason(manifest, profile)) || 'not checked on this Node'
}

async function record(command: RecordCommand): Promise<number> {
  const dirs =
    command.fixtures.length > 0 ? await resolveFixtureDirs(command.fixtures) : await findFixtures()
  if (dirs.length === 0) {
    console.error('no fixtures found')
    return 1
  }

  const planStarted = performance.now()
  const planned = await Promise.all(
    dirs.map(async (dir) => {
      const fixture = await readFixture(dir)
      return { fixture, reason: await fixtureSerialReason(fixture) }
    }),
  )
  const recordings: Recording<RecordJob>[] = planned.flatMap(({ fixture, reason }) =>
    fixture.manifest.runners.map((profile) => ({
      item: { fixture, profile },
      serial: reason !== undefined,
    })),
  )
  const serialByCategory: Record<SerialCategory, number> = { watch: 0, scm: 0, timing: 0 }
  for (const { fixture, reason } of planned) {
    if (reason !== undefined) serialByCategory[reason] += fixture.manifest.runners.length
  }
  const concurrency = command.concurrency ?? DEFAULT_CONCURRENCY

  let failed = false
  let skipped = 0
  const manifests = new Map(planned.map(({ fixture }) => [fixture.id, fixture.manifest]))
  const produced = new Set<string>()
  const alone = recordings.filter((recording) => recording.serial).length
  const categories = Object.entries(serialByCategory)
    .map(([category, count]) => `${category} ${count}`)
    .join(', ')
  console.log(
    `recording ${recordings.length} goldens, ${concurrency} at a time: ${alone} serial (${categories}), ${recordings.length - alone} pooled; planned in ${seconds(performance.now() - planStarted)}`,
  )
  await runRecordings(
    recordings,
    concurrency,
    ({ fixture, profile }) =>
      recordRead(fixture, profile, { check: command.check, keepWorkDir: command.keepWorkDir }),
    (result) => {
      produced.add(result.goldenPath)
      console.log(`${result.outcome.padEnd(9)} ${result.fixture} (${result.profile})`)
      if (result.workDir !== undefined) console.log(`          kept ${result.workDir}`)
      if (result.outcome === 'skipped') {
        skipped++
        console.log(
          `          golden ${skippedWording(manifests.get(result.fixture), result.profile)}: not run here`,
        )
      } else if (result.outcome === 'drift') {
        failed = true
        console.log(`${result.diff ?? ''}\n`)
      } else if (result.outcome === 'missing') {
        failed = true
        console.log(`          no golden at ${result.goldenPath}\n`)
      }
    },
    (phase, ms) => console.log(`${phase} phase: ${seconds(ms)}`),
  )
  if (skipped > 0) console.log(`${skipped} skipped: golden pinned to other Node majors`)
  if (failed) console.error('goldens are out of date: run `pnpm provino-harness record`')

  // A golden no fixture and runner produced would never be checked again: a runner dropped from
  // `fixture.json`, a fixture that lost its manifest, a stray file. Only a full check can say so.
  if (command.check) {
    const roots = command.fixtures.length > 0 ? command.fixtures : [defaultFixturesRoot()]
    const stale = await findStaleGoldens(roots, produced)
    for (const file of stale)
      console.log(`${'stale'.padEnd(9)} ${path.relative(process.cwd(), file)}`)
    if (stale.length > 0) {
      console.error('stale goldens: delete them, or restore the fixture and runner they belong to')
      failed = true
    }
  }
  return failed ? 1 : 0
}

async function main(argv: readonly string[]): Promise<number> {
  let command: HarnessCommand
  try {
    command = parseCommandLine(argv)
  } catch (error) {
    if (error instanceof HarnessError && error.code === 'HARNESS_USAGE') {
      console.error(`${error.message}\n\n${USAGE}`)
      return 2
    }
    throw error
  }
  switch (command.command) {
    case 'record':
      return record(command)
    case 'diff':
      return diffCommand(command, processIo)
    case 'convert':
      return convertCommand(command, processIo)
    case 'self-test':
      return selfTestCommand(command, processIo)
    case 'policy-diff':
      return policyDiff(command)
    case 'corpus':
      return corpusCommand(command, processIo)
    default: {
      const unexpected: never = command
      throw new Error(`unhandled command ${JSON.stringify(unexpected)}`)
    }
  }
}

// Each runner is spawned in its own process group, which Ctrl-C no longer reaches; a signal must
// end this process normally so those groups are taken down with it.
exitOnSignals()

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  if (error instanceof HarnessError) console.error(`${error.code}: ${error.message}`)
  else console.error(error)
  process.exitCode = 1
}
