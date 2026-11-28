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
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { viteModuleHost } from '@provino/transform/vite'

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

function positiveNumber(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(`bench:vite-host: --${flag} must be a number above 0 (got ${value})\n`)
    process.exit(2)
  }
  return parsed
}

const FIXTURES = join(import.meta.dirname, '../../../transform/fixtures/vite')
const NAMES = ['vue', 'svelte', 'tsconfig-paths', 'svgr'] as const
// A ref, not an import: the worker loads the bridge by path, as here.
const BRIDGE = join(import.meta.dirname, '../../../dialect-vitest/src/vite-bridge/index.ts')
const CHILD_FLAG = '--child'

/** The child: make one host, print the milliseconds it took. */
async function child(name: string): Promise<void> {
  const root = join(FIXTURES, name)
  const started = performance.now()
  await viteModuleHost({
    root,
    options: {
      root,
      configFile: join(root, 'vite.config.mjs'),
      mode: 'test',
      bridge: { module: BRIDGE, export: 'loadViteBridge' },
    },
    resolve: () => null,
  })
  process.stdout.write(`${(performance.now() - started).toFixed(2)}\n`)
}

function sample(name: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [...process.execArgv, fileURLToPath(import.meta.url), CHILD_FLAG, name],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    )
    let out = ''
    proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      out += chunk
    })
    proc.on('error', reject)
    proc.on('close', (code) => {
      const ms = Number.parseFloat(out.trim().split('\n').at(-1) ?? '')
      if (code === 0 && Number.isFinite(ms)) resolve(ms)
      else reject(new Error(`bench:vite-host: the ${name} child failed (exit ${String(code)})`))
    })
  })
}

async function main(): Promise<number> {
  let values: { readonly runs?: string | undefined; readonly 'max-ms'?: string | undefined }
  try {
    values = parseArgs({
      options: { runs: { type: 'string', default: '5' }, 'max-ms': { type: 'string' } },
    }).values
  } catch (error) {
    process.stderr.write(
      `bench:vite-host: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    return 2
  }
  const runs = positiveNumber('runs', values.runs) ?? 5
  if (!Number.isInteger(runs)) {
    process.stderr.write('bench:vite-host: --runs must be a whole number\n')
    return 2
  }
  const args = { runs, maxMs: positiveNumber('max-ms', values['max-ms']) }
  const samples = new Map<string, number[]>(NAMES.map((name) => [name, []]))
  for (let run = 0; run < args.runs; run++) {
    for (const name of NAMES) samples.get(name)?.push(await sample(name))
  }
  let missed = false
  for (const [name, values] of samples) {
    const mid = median(values)
    const over = args.maxMs !== undefined && mid > args.maxMs
    missed ||= over
    process.stdout.write(
      `${name}: median ${mid.toFixed(2)} ms (local)  [${values.map((v) => v.toFixed(2)).join(', ')}]${over ? '  over the bar' : ''}\n`,
    )
  }
  return missed ? 1 : 0
}

if (process.argv[2] === CHILD_FLAG) await child(process.argv[3] ?? '')
else process.exitCode = await main()
