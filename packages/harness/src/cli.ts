#!/usr/bin/env node
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { convertCommand } from './commands/convert.ts'
import { corpusCommand } from './commands/corpus.ts'
import { diffCommand } from './commands/diff.ts'
import { processIo } from './commands/io.ts'
import { selfTestCommand } from './commands/self-test.ts'
import { HarnessError } from './errors.ts'
import {
  defaultFixturesRoot,
  type Fixture,
  type FixtureProfile,
  findFixtures,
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
import { fixtureSerialReason } from './internal/record-plan.ts'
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

interface RecordJob {
  readonly fixture: Fixture
  readonly profile: FixtureProfile
}

// provino-harness record [--check] [--keep] [--concurrency <n>] [<fixture dir>...]
async function record(command: RecordCommand): Promise<number> {
  const dirs =
    command.fixtures.length > 0 ? await resolveFixtureDirs(command.fixtures) : await findFixtures()
  if (dirs.length === 0) {
    console.error('no fixtures found')
    return 1
  }

  const fixtures = await Promise.all(dirs.map((dir) => readFixture(dir)))
  const recordings: Recording<RecordJob>[] = []
  for (const fixture of fixtures) {
    const serial = (await fixtureSerialReason(fixture)) !== undefined
    for (const profile of fixture.manifest.runners) {
      recordings.push({ item: { fixture, profile }, serial })
    }
  }
  const concurrency = command.concurrency ?? availableParallelism()

  let failed = false
  const produced = new Set<string>()
  const alone = recordings.filter((recording) => recording.serial).length
  console.log(
    `recording ${recordings.length} goldens, ${concurrency} at a time: ${alone} serial, ${recordings.length - alone} pooled`,
  )
  const { error } = await runRecordings(
    recordings,
    concurrency,
    ({ fixture, profile }) =>
      recordRead(fixture, profile, { check: command.check, keepWorkDir: command.keepWorkDir }),
    (result) => {
      produced.add(result.goldenPath)
      console.log(`${result.outcome.padEnd(9)} ${result.fixture} (${result.profile})`)
      if (result.workDir !== undefined) console.log(`          kept ${result.workDir}`)
      if (result.outcome === 'drift') {
        failed = true
        console.log(`${result.diff ?? ''}\n`)
      } else if (result.outcome === 'missing') {
        failed = true
        console.log(`          no golden at ${result.goldenPath}\n`)
      }
    },
  )
  // The first failure in fixture order ends the command as a serial run's did.
  if (error !== undefined) throw error.error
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
