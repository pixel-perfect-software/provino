// `run()` of `provino/node` for the in-process tests. CI's Node 22.15 legs set
// `PROVINO_TEST_BUILT=1` (D227; `testBuilt` in `support.ts`): the coordinator and the workers it
// forks then start from the built `dist`, not from TypeScript source that Node 22.x strips on
// every load. Elsewhere the source entry runs as before.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type * as SourceNode from 'provino/node'
import { testBuilt } from './support.ts'

async function loadEntry(): Promise<typeof SourceNode> {
  if (!testBuilt()) return await import('provino/node')
  const built = new URL('../dist/node.js', import.meta.url)
  if (!existsSync(fileURLToPath(built))) {
    throw new Error('PROVINO_TEST_BUILT=1 needs the built package: run `pnpm build` first')
  }
  return await import(built.href)
}

const entry: typeof SourceNode = await loadEntry()

export const run: typeof SourceNode.run = entry.run
