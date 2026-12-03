import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'provino'
import {
  Collect,
  linkProvino,
  nativeRunArgs,
  outcomesByFile,
  scratch,
  spawnCli,
} from './support.ts'

/** The bin's `main` and the example text, loaded by URL: the type-test project includes this directory but not the package's source. */
const { main } = (await import(new URL('../src/internal/cli.ts', import.meta.url).href)) as {
  main(
    argv: readonly string[],
    io: { cwd: string; stdout: Writable; stderr: Writable },
  ): Promise<number>
}
const { EXAMPLE_TEXT } = (await import(
  new URL('../src/internal/init-command.ts', import.meta.url).href
)) as { EXAMPLE_TEXT: string }

/** A fresh project directory: an ES module package with Provino linked in, as an install leaves it. */
function freshProject(): string {
  const dir = scratch('provino-init-')
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n')
  linkProvino(dir)
  return dir
}

/** `provino <argv>` in `cwd`, in this process. */
async function init(
  cwd: string,
  argv: readonly string[] = ['init'],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Collect()
  const stderr = new Collect()
  const code = await main(argv, { cwd, stdout, stderr })
  return { code, stdout: stdout.text, stderr: stderr.text }
}

describe('provino init', () => {
  it('writes a config and an example that passes on a real run', async () => {
    const dir = freshProject()
    const done = await init(dir)
    expect(done.code).toBe(0)
    expect(done.stdout).toContain('wrote provino.config.ts')
    expect(done.stdout).toContain('wrote test/example.test.ts')
    expect(done.stdout).toContain('pnpm exec provino')

    const ran = await spawnCli(nativeRunArgs('forks', 1, 'provino.config.ts'), { cwd: dir })
    expect(ran.code).toBe(0)
    const outcomes = [...(await outcomesByFile(dir)).entries()]
    expect(outcomes).toHaveLength(1)
    const [name, statuses] = outcomes[0] ?? []
    expect(name).toBe('example.test.ts')
    const tests = (statuses ?? '').split(',')
    expect(tests).toHaveLength(3)
    for (const status of tests) expect(status).toMatch(/pass/i)
  })

  it('keeps every file byte for byte on a second run', async () => {
    const dir = freshProject()
    await init(dir)
    const config = join(dir, 'provino.config.ts')
    const example = join(dir, 'test/example.test.ts')
    const before = [readFileSync(config, 'utf8'), readFileSync(example, 'utf8')]
    const again = await init(dir)
    expect(again.code).toBe(0)
    expect(again.stdout).toContain('found provino.config.ts')
    expect(again.stdout).not.toMatch(/^wrote /m)
    expect([readFileSync(config, 'utf8'), readFileSync(example, 'utf8')]).toEqual(before)
  })

  it('keeps an existing example and still writes the config', async () => {
    const dir = freshProject()
    mkdirSync(join(dir, 'test'))
    writeFileSync(join(dir, 'test/example.test.ts'), '// mine\n')
    const done = await init(dir)
    expect(done.code).toBe(0)
    expect(done.stdout).toContain('wrote provino.config.ts')
    expect(done.stdout).toContain('kept test/example.test.ts')
    expect(readFileSync(join(dir, 'test/example.test.ts'), 'utf8')).toBe('// mine\n')
  })

  it('writes nothing when a parent directory holds a config', async () => {
    const parent = freshProject()
    writeFileSync(join(parent, 'provino.config.mjs'), 'export default {}\n')
    const child = join(parent, 'packages/app')
    mkdirSync(child, { recursive: true })
    const done = await init(child)
    expect(done.code).toBe(0)
    expect(done.stdout).toContain('found ../../provino.config.mjs')
    expect(done.stdout).toContain('init sets up a project without a config')
    expect(existsSync(join(child, 'provino.config.ts'))).toBe(false)
    expect(existsSync(join(child, 'test'))).toBe(false)
  })

  it('writes nothing beside a Jest config', async () => {
    const dir = freshProject()
    writeFileSync(join(dir, 'jest.config.js'), 'module.exports = {}\n')
    const done = await init(dir)
    expect(done.code).toBe(0)
    expect(done.stdout).toContain('found jest.config.js')
    expect(existsSync(join(dir, 'provino.config.ts'))).toBe(false)
    expect(existsSync(join(dir, 'test'))).toBe(false)
  })

  it('says in one line what is in the way when test is a file, and writes nothing', async () => {
    const dir = freshProject()
    writeFileSync(join(dir, 'test'), 'not a directory\n')
    const done = await init(dir)
    expect(done.code).toBe(2)
    expect(done.stdout).toBe('')
    expect(done.stderr).toBe(
      "Provino: can't write test/example.test.ts: test exists and is not a directory\n",
    )
    expect(existsSync(join(dir, 'provino.config.ts'))).toBe(false)
  })

  it('shows the same example in wiki/native.md', () => {
    const wiki = readFileSync(
      fileURLToPath(new URL('../../../wiki/native.md', import.meta.url)),
      'utf8',
    )
    const block = /```ts\n\/\/ test\/example\.test\.ts\n([\s\S]*?)```/.exec(wiki)
    expect(block?.[1]).toBe(EXAMPLE_TEXT)
  })
})
