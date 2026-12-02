// T1.4: a `provino.config.ts` Node's type stripping can't take (an enum, a parameter property, a
// local helper with an enum) loads through Provino's own Oxc transform, on the source bin and the
// built one, and the project's tests run.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, test } from 'provino'
import { type BinKind, runBin, whenFileEnds } from './support.ts'

const FILES: Readonly<Record<string, string>> = {
  'package.json': '{"type":"module"}\n',
  'modes.ts': 'export enum Mode { Tests = "tests" }\n',
  'provino.config.ts': [
    "import { Mode } from './modes.ts'",
    'class Globs { constructor(public readonly dir: string) {} }',
    'enum Suffix { Test = ".test.ts" }',
    'export default { include: [new Globs(Mode.Tests).dir + "/**/*" + Suffix.Test] }',
    '',
  ].join('\n'),
  'tests/a.test.ts':
    "import { test, expect } from 'provino'\ntest('a', () => { expect(1).toBe(1) })\n",
}

function project(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'provino-tsconfig-')))
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  whenFileEnds(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('a TypeScript config Node cannot strip', () => {
  for (const kind of ['source', 'built'] as const satisfies readonly BinKind[]) {
    test(`the ${kind} bin loads it through Oxc and runs the project`, async () => {
      const run = await runBin(kind, ['run'], { cwd: project() })
      expect(run.stderr).not.toContain('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX')
      expect(run.status).toBe(0)
    })
  }
})
