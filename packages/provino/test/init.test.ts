import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'provino'
import { linkProvino, outcomesByFile, scratch, spawnCli } from './support.ts'

/** A fresh project directory: an ES module package with Provino linked in, as an install leaves it. */
function freshProject(): string {
  const dir = scratch('provino-init-')
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n')
  linkProvino(dir)
  return dir
}

const RUN = [
  'run',
  '--pool',
  'forks',
  '--maxWorkers',
  '1',
  '--reporter',
  'normalized-json',
  '--outputFile',
  'results.json',
]

describe('provino init', () => {
  it('writes a config and an example that uses lazy, an override and parent(), and it passes', async () => {
    const dir = freshProject()
    const init = await spawnCli(['init'], { cwd: dir })
    expect(init.code).toBe(0)
    expect(init.stdout).toContain('wrote provino.config.ts')
    expect(init.stdout).toContain('wrote test/example.test.ts')
    expect(init.stdout).toContain('pnpm exec provino')
    const example = readFileSync(join(dir, 'test/example.test.ts'), 'utf8')
    expect(example).toContain('lazy')
    expect(example).toContain('.override(')
    expect(example).toContain('parent()')

    const ran = await spawnCli(RUN, { cwd: dir })
    expect(ran.code).toBe(0)
    const outcomes = [...(await outcomesByFile(dir)).values()]
    expect(outcomes).toHaveLength(1)
    const tests = (outcomes[0] ?? '').split(',')
    expect(tests).toHaveLength(3)
    for (const status of tests) expect(status).toMatch(/pass/i)
  })

  it('a second init writes nothing and keeps the files byte for byte', async () => {
    const dir = freshProject()
    await spawnCli(['init'], { cwd: dir })
    const config = join(dir, 'provino.config.ts')
    const example = join(dir, 'test/example.test.ts')
    writeFileSync(config, '// mine\nexport default {}\n')
    writeFileSync(example, '// mine too\n')
    const again = await spawnCli(['init'], { cwd: dir })
    expect(again.code).toBe(0)
    expect(again.stdout).toContain('kept the existing config')
    expect(again.stdout).toContain('kept test/example.test.ts')
    expect(again.stdout).not.toContain('wrote')
    expect(readFileSync(config, 'utf8')).toBe('// mine\nexport default {}\n')
    expect(readFileSync(example, 'utf8')).toBe('// mine too\n')
  })

  it('keeps an existing config of any extension and still writes the example', async () => {
    const dir = freshProject()
    writeFileSync(
      join(dir, 'provino.config.mjs'),
      "export default { include: ['test/**/*.test.ts'] }\n",
    )
    const init = await spawnCli(['init'], { cwd: dir })
    expect(init.code).toBe(0)
    expect(existsSync(join(dir, 'provino.config.ts'))).toBe(false)
    expect(readFileSync(join(dir, 'provino.config.mjs'), 'utf8')).toBe(
      "export default { include: ['test/**/*.test.ts'] }\n",
    )
    expect(init.stdout).toContain('wrote test/example.test.ts')
  })

  it('an unknown flag or argument is a usage error (exit 2) and writes nothing', async () => {
    const dir = freshProject()
    for (const args of [
      ['init', '--force'],
      ['init', 'here'],
    ]) {
      const ended = await spawnCli(args, { cwd: dir })
      expect(ended.code).toBe(2)
      expect(ended.stderr).toContain('Usage: provino')
    }
    expect(existsSync(join(dir, 'provino.config.ts'))).toBe(false)
    expect(existsSync(join(dir, 'test'))).toBe(false)
  })

  it('is listed in the usage text', async () => {
    const help = await spawnCli(['--help'], { cwd: freshProject() })
    expect(help.stdout).toMatch(/^ {2}init /m)
  })
})
