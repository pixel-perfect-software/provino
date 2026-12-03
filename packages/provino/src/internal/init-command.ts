import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { ExitCode } from '@provino/orchestrator'
import { findProjectConfig } from './detect.ts'

/** Where `provino init` writes, and what it can say to. */
export interface InitIo {
  readonly stdout: NodeJS.WritableStream
  readonly stderr: NodeJS.WritableStream
  readonly cwd: string
}

/** The config `provino init` writes when no project config is found. */
const CONFIG_FILE = 'provino.config.ts'

const CONFIG_TEXT = `import { defineConfig } from 'provino/config'

export default defineConfig({
  include: ['test/**/*.test.ts'],
})
`

/** The example test, inside `include` above. */
const EXAMPLE_FILE = 'test/example.test.ts'

/** The text of the example test (`wiki/native.md` shows the same, and a test holds them equal). */
export const EXAMPLE_TEXT = `import { describe, expect, it, lazy } from 'provino'

// Values are built when a test first reads them, and each test gets its own.
const $ = lazy
  .let('user', () => ({ name: 'Ada' }))
  .let('greeting', ({ user }) => \`Hello, \${user.name}\`)

describe('greeting', () => {
  it('greets the default user', () => {
    expect($.greeting).toBe('Hello, Ada')
  })

  describe('for another user', () => {
    // An override replaces a value in this describe, and parent() reads the one it replaces.
    $.override('user', (_deps, { parent }) => ({ ...parent(), name: 'Grace' }))

    it('builds the greeting from the overridden user', () => {
      expect($.greeting).toBe('Hello, Grace')
    })
  })

  it('adds punctuation to the greeting', () => {
    // Data only this test uses stays a plain const.
    const punctuation = '!'
    expect(\`\${$.greeting}\${punctuation}\`).toBe('Hello, Ada!')
  })
})
`

/** A file system problem with one path, said in one line. */
class InitFailure extends Error {}

/** One line for a file system error at `path`. */
function failure(cwd: string, path: string, error: unknown): InitFailure {
  const reason =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : String(error)
  return new InitFailure(`can't write ${relative(cwd, path)}: ${reason}`)
}

/**
 * Whether `rel` (under `cwd`) is to be written or is already a file. Each part that exists must
 * be a directory, and the last a file: anything else is an `InitFailure` naming the path.
 */
async function plan(cwd: string, rel: string): Promise<'write' | 'keep'> {
  const parts = rel.split('/')
  let path = cwd
  for (const [index, part] of parts.entries()) {
    path = join(path, part)
    let info: Awaited<ReturnType<typeof stat>>
    try {
      info = await stat(path)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return 'write'
      throw failure(cwd, path, error)
    }
    const last = index === parts.length - 1
    if (last ? !info.isFile() : !info.isDirectory()) {
      throw new InitFailure(
        `can't write ${rel}: ${relative(cwd, path)} exists and is not a ${last ? 'file' : 'directory'}`,
      )
    }
  }
  return 'keep'
}

/** Writes `text` to `file` unless something is already there: never overwrites, even in a race. */
async function writeNew(cwd: string, file: string, text: string): Promise<'wrote' | 'kept'> {
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text, { flag: 'wx' })
    return 'wrote'
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return 'kept'
    throw failure(cwd, file, error)
  }
}

/**
 * `provino init`: with no Provino, Jest or Vitest config in the working directory or a parent
 * (the lookup bare `provino` makes), writes `provino.config.ts` and `test/example.test.ts`, a test
 * that uses `lazy`, an override and `parent()`. With one, it writes nothing and says so. It never
 * overwrites a file, prompts, installs or edits `package.json`. A file system problem is one line
 * on stderr and the usage-error exit, found before anything is written.
 * @internal
 */
export async function runInit(io: InitIo): Promise<number> {
  const { cwd } = io
  const found = await findProjectConfig(cwd)
  if (found !== undefined) {
    const name = relative(cwd, found) || '.'
    await io.stdout.write(
      `found ${name}: init sets up a project without a config, so it wrote nothing\n`,
    )
    return ExitCode.Pass
  }
  try {
    const config = await plan(cwd, CONFIG_FILE)
    const example = await plan(cwd, EXAMPLE_FILE)
    const lines: string[] = []
    for (const [rel, text, state] of [
      [CONFIG_FILE, CONFIG_TEXT, config],
      [EXAMPLE_FILE, EXAMPLE_TEXT, example],
    ] as const) {
      const outcome = state === 'keep' ? 'kept' : await writeNew(cwd, join(cwd, rel), text)
      lines.push(outcome === 'wrote' ? `wrote ${rel}` : `kept ${rel} (already there)`)
    }
    lines.push('', 'Next: run pnpm exec provino (or provino, when it is on your PATH)', '')
    await io.stdout.write(lines.join('\n'))
    return ExitCode.Pass
  } catch (error) {
    if (!(error instanceof InitFailure)) throw error
    await io.stderr.write(`Provino: ${error.message}\n`)
    return ExitCode.UsageError
  }
}
