// T3.9's bench: what a worker pays to make a Vite project's module host (`viteModuleHost`: the
// project's own `vitest/node` imported, its config read again through the bridge, every plugin's
// `config`/`configResolved` and `buildStart`), against T3.9's bar of 100 ms per worker. Each sample
// is a fresh process (a worker makes the host once, cold), timed inside the child from the
// factory's call to its host, over the four plugin fixtures (`fixtures/vite/{vue,svelte,
// tsconfig-paths,svgr}`), the fixtures interleaved, `--runs` of each (default 5); every sample and
// each fixture's median are printed. Every number is `local`. Not run in CI (D160): measured in the
// final pass.
//
// Usage: node --conditions=provino-source packages/bench/src/vite-host/cli.ts
//          [--runs 5] [--max-ms 100]
// Exit 0 when no bar is missed (or none is set), 1 when a fixture's median is over `--max-ms` or a
// child fails, 2 on usage.
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { exitOnSignals, runProcess } from '@provino/harness'
import { viteModuleHost } from '@provino/transform/vite'
import { BenchError } from '../errors.ts'
import {
  overBar,
  parseLimit,
  parseOrExitUsage,
  readSample,
  SAMPLE_PREFIX,
} from '../internal/limits.ts'
import { median } from '../stats.ts'

const FIXTURES = join(import.meta.dirname, '../../../transform/fixtures/vite')
const NAMES = ['vue', 'svelte', 'tsconfig-paths', 'svgr'] as const
// A ref, not an import: the worker loads the bridge by path, as here.
const BRIDGE = join(import.meta.dirname, '../../../dialect-vitest/src/vite-bridge/index.ts')
const CHILD_FLAG = '--child'
const KEYS = ['ms'] as const

/** The child: make one host, print the milliseconds it took as a sample line. */
async function child(name: string): Promise<void> {
  const root = join(FIXTURES, name)
  const started = performance.now()
  await viteModuleHost({
    root,
    options: {
      configFile: join(root, 'vite.config.mjs'),
      mode: 'test',
      bridge: { module: BRIDGE, export: 'loadViteBridge' },
    },
    resolve: () => null,
  })
  process.stdout.write(`${SAMPLE_PREFIX}${JSON.stringify({ ms: performance.now() - started })}\n`)
}

async function sample(name: string): Promise<number> {
  const result = await runProcess(
    process.execPath,
    [...process.execArgv, fileURLToPath(import.meta.url), CHILD_FLAG, name],
    { cwd: process.cwd(), env: process.env, timeoutMs: 120_000 },
  )
  const read = readSample(result.output, KEYS)
  if (result.exitCode !== 0 || read === undefined) {
    throw new Error(
      `bench:vite-host: the ${name} child exited ${result.exitCode}:\n${result.output}`,
    )
  }
  return read.ms
}

async function main(): Promise<number> {
  const { runs, maxMs } = parseOrExitUsage('bench:vite-host', () => {
    const { values } = parseArgs({
      options: { runs: { type: 'string', default: '5' }, 'max-ms': { type: 'string' } },
    })
    const count = parseLimit('runs', values.runs) ?? 5
    if (!Number.isInteger(count) || count < 1) {
      throw new BenchError(
        'BENCH_USAGE',
        `--runs needs a whole number of 1 or more, got "${values.runs}"`,
      )
    }
    const bar = parseLimit('max-ms', values['max-ms'])
    if (bar !== undefined && bar <= 0) {
      throw new BenchError(
        'BENCH_USAGE',
        `--max-ms needs a number above 0, got "${values['max-ms']}"`,
      )
    }
    return { runs: count, maxMs: bar }
  })
  const samples = new Map<string, number[]>(NAMES.map((name) => [name, []]))
  for (let run = 0; run < runs; run++) {
    for (const name of NAMES) samples.get(name)?.push(await sample(name))
  }
  let missed = false
  for (const [name, values] of samples) {
    const mid = median(values)
    const over = maxMs !== undefined && overBar(mid, maxMs)
    missed ||= over
    process.stdout.write(
      `${name}: median ${mid.toFixed(2)} ms (local)  [${values.map((v) => v.toFixed(2)).join(', ')}]${over ? '  over the bar' : ''}\n`,
    )
  }
  return missed ? 1 : 0
}

if (process.argv[2] === CHILD_FLAG) {
  await child(process.argv[3] ?? '')
} else {
  // Each sample is a child in its own process group, so Ctrl-C must end them through this hook.
  exitOnSignals()
  process.exitCode = await main()
}
