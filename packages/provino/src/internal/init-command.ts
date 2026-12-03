import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { findConfigInDirectory } from '@provino/config'
import { ExitCode } from '@provino/orchestrator'
import type { CliIo } from './cli.ts'
import { USAGE } from './usage.ts'
import { UsageError } from './usage-error.ts'

/** The config `provino init` writes when the directory has none. */
const CONFIG_FILE = 'provino.config.ts'

const CONFIG_TEXT = `import { defineConfig } from 'provino/config'

export default defineConfig({
  include: ['test/**/*.test.ts'],
})
`

/** The example test, inside `include` above. */
const EXAMPLE_FILE = 'test/example.test.ts'

const EXAMPLE_TEXT = `import { describe, expect, it, lazy } from 'provino'

// Lazy variables are built the first time a test reads them, and each test gets its own.
// Use them for the values several tests share, so a test names only what it changes.
const $ = lazy
  .let('user', () => ({ name: 'Ada', admin: false }))
  .let('greeting', ({ user }) => \`Hello, \${user.name}\`)

describe('greeting', () => {
  it('is built from the user', () => {
    expect($.greeting).toBe('Hello, Ada')
  })

  describe('for an admin', () => {
    // An override replaces a value for the tests in this describe, and parent() reads the
    // definition it replaces. Everything that depends on \`user\` sees the override.
    $.override('user', (_deps, { parent }) => ({ ...parent(), admin: true }))

    it('changes the user and what is built from it', () => {
      expect($.user.admin).toBe(true)
      expect($.greeting).toBe('Hello, Ada')
    })
  })

  it('keeps data only this test uses as a plain const', () => {
    // A value one test uses stays a plain const: a reader sees where it comes from.
    const shout = 'HELLO, ADA'
    expect($.greeting.toUpperCase()).toBe(shout)
  })
})
`

/** What happened to one file `init` was asked to write. */
type Outcome = 'wrote' | 'kept'

/** Writes `text` to `file` unless something is already there: never overwrites, even in a race. */
async function writeNew(file: string, text: string): Promise<Outcome> {
  await mkdir(dirname(file), { recursive: true })
  try {
    await writeFile(file, text, { flag: 'wx' })
    return 'wrote'
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return 'kept'
    throw error
  }
}

/**
 * `provino init`: writes `provino.config.ts` (only when the working directory has no
 * `provino.config.*`) and `test/example.test.ts`, a test that uses `lazy`, an override and
 * `parent()`. It never overwrites a file, prompts, installs or edits `package.json`; it prints what
 * it wrote and the command to run next.
 * @internal
 */
export async function runInit(args: readonly string[], io: CliIo): Promise<number> {
  const stdout = io.stdout ?? process.stdout
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    await stdout.write(USAGE)
    return ExitCode.Pass
  }
  const unknown = args[0]
  if (unknown !== undefined) {
    throw new UsageError(
      unknown.startsWith('-')
        ? `unknown option for init: ${unknown}`
        : `init takes no arguments (got "${unknown}")`,
    )
  }
  const cwd = io.cwd ?? process.cwd()
  const lines: string[] = []
  const existing = await findConfigInDirectory(cwd)
  if (existing === undefined) {
    const config = await writeNew(join(cwd, CONFIG_FILE), CONFIG_TEXT)
    lines.push(config === 'wrote' ? `wrote ${CONFIG_FILE}` : `kept ${CONFIG_FILE} (already there)`)
  } else {
    lines.push(`kept the existing config (${existing.slice(cwd.length + 1) || existing})`)
  }
  const example = await writeNew(join(cwd, EXAMPLE_FILE), EXAMPLE_TEXT)
  lines.push(example === 'wrote' ? `wrote ${EXAMPLE_FILE}` : `kept ${EXAMPLE_FILE} (already there)`)
  lines.push('', 'Next: run pnpm exec provino (or provino, when it is on your PATH)', '')
  await stdout.write(lines.join('\n'))
  return ExitCode.Pass
}
