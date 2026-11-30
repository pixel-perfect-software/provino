#!/usr/bin/env node
// `pnpm bench:loader <check|isolation|graph|claims|per-file|ui-library|megamorphic|e2e>`: Track 2's Spike A,
// ported (B06), and the loader benches added since.
//   check      run the fixture through the loader; the bar is 600/600 and 0 isolation
//              violations under `registry` (`--tier none` shows the check can fail)
//   isolation  bench-registry: total ms for 200 files under `none` and `registry`, and the
//              per-file overhead (bar ≤1 ms/file on Node 24 with --max-overhead-ms 1)
//   graph      T2.6's node_modules graph: the corpus, its edges against oxc-parser, and the cold and
//              warm medians (`--max-cold-ms 300 --max-warm-ms 20`)
//   claims     the cost of the claims verdicts over 2,000 claimed files of one package (no bar)
//   per-file   the cost of settling the per-file set (D132) on a hub with 3,000 per-file
//              importers and one shared one (no bar)
//   ui-library a UI library graph of about 3,000 CommonJS modules evaluated per file under
//              jsdom: `provino jest -w 1` against Jest 30.5 on the same project, interleaved; file 1,
//              files 2..N and the memory after each file (`--files n --runs n --only
//              provino,jest,baseline --baseline <checkout> --idle-memory-limit <limit> --esm --keep`;
//              no bar)
//   megamorphic a per-file package with a class and a hot loop over its instances, under jsdom:
//              `provino jest -w 1` against Jest 30.5 (and a `--baseline <checkout>`), interleaved;
//              each file's hot loop, files 2-5 against the last 5 (`--files n --runs n --only
//              provino,jest,baseline --baseline <checkout> --keep`; no bar)
//   native-path B29e's spike (P50): a generated corpus of TypeScript ES modules loaded whole under
//              isolation `none`, Provino's loader engine against Node's own ES-module loader
//              (registerHooks stripping, compile cache), fresh processes, interleaved, per-file
//              medians and their ratio (`--files n --runs n --keep`, `--files` at least 2; no bar)
//   e2e        bench-e2e: process start to exit for 200 files and 1 file, Provino's loader vs
//              Jest 30.5 with @swc/jest; a first per-file signal, not a gate
// Every number is labelled `local`, and none is a Track 12 R5 BenchRecord (`provino-bench run`
// writes those). `ui-library`, `megamorphic` and `e2e` time child processes; the others run in
// this process.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { parseLimit } from '../internal/limits.ts'
import { claimsLines } from './claims.ts'
import { e2eLines, isolationLines, measureE2e, measureIsolation } from './e2e.ts'
import { FIXTURE_FILES, TESTS_PER_FILE, writeLoaderFixture } from './fixture.ts'
import { graphChild, graphCommand } from './graph-cli.ts'
import { MEGAMORPHIC_TESTS, megamorphicLines } from './megamorphic.ts'
import { nativePathLines } from './native-path.ts'
import { perFileLines } from './per-file.ts'
import { createFixtureLoader, type LoaderTier, runFixture } from './run.ts'
import type { Subject } from './subjects.ts'
import { UI_LIBRARY_TESTS, uiLibraryLines } from './ui-library.ts'

const { positionals, values: args } = parseArgs({
  allowPositionals: true,
  options: {
    tier: { type: 'string', default: 'registry' },
    heavy: { type: 'boolean', default: false },
    'max-overhead-ms': { type: 'string' },
    'max-cold-ms': { type: 'string' },
    'max-warm-ms': { type: 'string' },
    files: { type: 'string' },
    runs: { type: 'string' },
    only: { type: 'string' },
    keep: { type: 'boolean', default: false },
    esm: { type: 'boolean', default: false },
    baseline: { type: 'string' },
    'idle-memory-limit': { type: 'string' },
    functions: { type: 'string' },
  },
})
const command = positionals[0]

// Parsed before any run, so a mistyped bar fails at once.
const maxOverheadMs = parseLimit('max-overhead-ms', args['max-overhead-ms'])
const maxColdMs = parseLimit('max-cold-ms', args['max-cold-ms'])
const maxWarmMs = parseLimit('max-warm-ms', args['max-warm-ms'])

// The graph commands need no fixture tree.
if (command === 'graph-child') {
  await graphChild(positionals[1], positionals[2])
  process.exit(0)
}
if (command === 'graph') {
  const { lines: graphLines, exitCode } = await graphCommand({ maxColdMs, maxWarmMs })
  process.stdout.write(`${graphLines.join('\n')}\n`)
  process.exit(exitCode)
}

const usage = (message: string): never => {
  process.stderr.write(`${message}\n`)
  process.exit(2)
}

const count = (name: string, value: string | undefined, fallback: number): number => {
  const parsed = value === undefined ? fallback : Number(value)
  if (!Number.isInteger(parsed) || parsed < 1) {
    usage(`--${name} must be a positive integer, got ${value}`)
  }
  return parsed
}

/**
 * The subjects of a command that runs child processes (`--only`); by default every one that can
 * run: the baseline only with a checkout, Jest only on CommonJS.
 */
function subjectsOf(esm: boolean): Subject[] {
  const subjects: Subject[] = []
  const defaults = [
    'provino',
    ...(esm ? [] : ['jest']),
    ...(args.baseline === undefined ? [] : ['baseline']),
  ]
  for (const name of (args.only ?? defaults.join(',')).split(',')) {
    if (name !== 'provino' && name !== 'jest' && name !== 'baseline') {
      usage(`--only takes provino, jest and baseline, got ${name}`)
    } else if (name === 'baseline' && args.baseline === undefined) {
      usage('--only baseline needs --baseline <checkout>')
    } else if (name === 'jest' && esm) {
      usage('--esm runs Provino only: Jest leaves ES modules untransformed')
    } else {
      subjects.push(name)
    }
  }
  return subjects
}

if (command === 'megamorphic') {
  const files = count('files', args.files, MEGAMORPHIC_TESTS)
  if (files < 10) usage(`--files must be at least 10 (files 2-5 and the last 5), got ${files}`)
  const lines = await megamorphicLines({
    files,
    runs: count('runs', args.runs, 3),
    keep: args.keep,
    subjects: subjectsOf(false),
    ...(args.baseline === undefined ? {} : { baseline: args.baseline }),
  })
  process.stdout.write(`${lines.join('\n')}\n`)
  process.exit(0)
}

if (command === 'ui-library') {
  const lines = await uiLibraryLines({
    files: count('files', args.files, UI_LIBRARY_TESTS),
    runs: count('runs', args.runs, 3),
    keep: args.keep,
    esm: args.esm,
    functions: args.functions === undefined ? 0 : count('functions', args.functions, 0),
    subjects: subjectsOf(args.esm),
    ...(args.baseline === undefined ? {} : { baseline: args.baseline }),
    ...(args['idle-memory-limit'] === undefined
      ? {}
      : { idleMemoryLimit: args['idle-memory-limit'] }),
  })
  process.stdout.write(`${lines.join('\n')}\n`)
  process.exit(0)
}

if (command === 'claims') {
  process.stdout.write(`${(await claimsLines()).join('\n')}\n`)
  process.exit(0)
}

if (command === 'per-file') {
  process.stdout.write(`${perFileLines().join('\n')}\n`)
  process.exit(0)
}

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-fixture-')))
const lines: string[] = []
let ok = true
try {
  const files = writeLoaderFixture(dir, { heavy: args.heavy })
  const variant = args.heavy ? 'heavy' : 'default'
  if (command === 'check') {
    const tier: LoaderTier = args.tier === 'none' ? 'none' : 'registry'
    const result = await runFixture(createFixtureLoader(dir), files, tier)
    const total = FIXTURE_FILES * TESTS_PER_FILE
    lines.push(
      `loader check (local, Node ${process.version}, ${variant} fixture, tier ${tier})`,
      `  passed ${result.passed}/${total}, isolation violations ${result.violations}`,
      ...result.failures.map((failure) => `    ${failure}`),
    )
    if (tier === 'registry' && (result.passed !== total || result.violations !== 0)) {
      ok = false
      lines.push(`FAIL the bar is ${total}/${total} with 0 isolation violations`)
    }
  } else if (command === 'isolation') {
    const result = await measureIsolation(dir, files)
    lines.push(...isolationLines(result, variant))
    // Written `!(measured <= bar)` so a NaN measurement fails the bar instead of passing it.
    if (maxOverheadMs !== undefined && !(result.overheadMsPerFile <= maxOverheadMs)) {
      ok = false
      lines.push(
        `FAIL overhead ${result.overheadMsPerFile.toFixed(2)} ms/file is above ${maxOverheadMs}`,
      )
    }
  } else if (command === 'e2e') {
    lines.push(...e2eLines(await measureE2e(dir)))
  } else if (command === 'native-path') {
    const nativeFiles = count('files', args.files, 200)
    if (nativeFiles < 2) {
      usage(
        `--files must be at least 2 (the first file is reported apart from the rest), got ${nativeFiles}`,
      )
    }
    lines.push(
      ...(await nativePathLines({
        files: nativeFiles,
        runs: count('runs', args.runs, 5),
        keep: args.keep,
      })),
    )
  } else {
    ok = false
    lines.push(
      'usage: bench:loader <check|isolation|graph|claims|per-file|ui-library|megamorphic|native-path|e2e> [--tier registry|none] [--heavy] [--max-overhead-ms N] [--max-cold-ms N --max-warm-ms N]',
    )
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
process.stdout.write(`${lines.join('\n')}\n`)
process.exitCode = ok ? 0 : 1
