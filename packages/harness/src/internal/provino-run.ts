// `run()` of `provino/node` for the harness's end-to-end checks. CI's Node 22.15 legs set
// `PROVINO_TEST_BUILT=1` (D227): Node 22.x strips TypeScript on every load and never caches it, so
// the coordinator and the workers it forks start from the built `dist` there. Elsewhere, and
// locally, the source entry runs as before.

import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import type { run as sourceRun } from 'provino/node'

/** The `run()` the end-to-end checks call: the built one under `PROVINO_TEST_BUILT=1`, else the source. */
export async function loadRun(): Promise<typeof sourceRun> {
  if (process.env.PROVINO_TEST_BUILT === '1') {
    const manifest = fileURLToPath(import.meta.resolve('provino/package.json'))
    const built: { run: typeof sourceRun } = await import(
      path.join(path.dirname(manifest), 'dist', 'node.js')
    )
    return built.run
  }
  return (await import('provino/node')).run
}
