// The helpers in `support.ts` that decide how a test starts the bin.
import { describe, expect, it } from 'provino'
import { binArgv } from './support.ts'

describe('binArgv', () => {
  // The test workers run with it on Node 24 (`tooling/packaging/src/dogfood.ts`); a bin child that
  // starts TypeScript worker threads needs it as much.
  it("passes on the test process's --no-wasm-code-gc, from source and built", () => {
    const execArgv = ['--conditions=provino-source', '--no-wasm-code-gc']
    for (const bin of ['source', 'built'] as const) {
      expect(binArgv(['run'], [], { bin, execArgv })).toContain('--no-wasm-code-gc')
    }
  })

  it('adds no flag the test process does not have', () => {
    const argv = binArgv(['run'], ['--inspect'], { bin: 'source', execArgv: ['--conditions=x'] })
    expect(argv).not.toContain('--no-wasm-code-gc')
    expect(argv.slice(0, 2)).toEqual(['--conditions=provino-source', '--inspect'])
  })
})
