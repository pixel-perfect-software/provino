// The builtin `vm` a module gets at the `registry` tier is Node's own, shared like any builtin: its
// this-context calls run on the global the worker runs, in one realm (D285: no outer context is
// made for it, whatever the dialect).
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as NodeVm from 'node:vm'
import { afterAll, expect, it } from 'provino'
import { loaderOptionsFor } from './internal/test-support.ts'
import { createLoader } from './loader.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const nodeVm = createRequire(import.meta.url)('node:vm') as typeof NodeVm

interface Required {
  readonly bare: typeof NodeVm
  readonly prefixed: typeof NodeVm
}

interface Imported {
  readonly byDefault: typeof NodeVm
}

it("serves Node's own vm, whose runInThisContext runs on the worker's global", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provino-loader-vm-')))
  roots.push(root)
  writeFileSync(
    join(root, 'required.ts'),
    "module.exports = { bare: require('vm'), prefixed: require('node:vm') }\n",
  )
  writeFileSync(
    join(root, 'imported.ts'),
    "import byDefault from 'node:vm'\nexport { byDefault }\n",
  )
  const loader = createLoader(loaderOptionsFor(root))
  const file = loader.createFileRegistry(join(root, 'imported.ts'), { tier: 'registry' })
  try {
    const required = await file.import<Required>(join(root, 'required.ts'))
    const imported = await file.import<Imported>(join(root, 'imported.ts'))
    expect(required.bare).toBe(nodeVm)
    expect(required.prefixed).toBe(nodeVm)
    expect(imported.byDefault).toBe(nodeVm)
    expect(required.bare.runInThisContext('globalThis')).toBe(globalThis)
  } finally {
    await file.dispose()
  }
})
