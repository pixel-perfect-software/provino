import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const frames: Record<string, string[]> = {}

/** The frames of `stack` in this file, and the engine's `Promise.all` ones, without the directory. */
function ours(stack: unknown): string[] {
  return (
    String(stack)
      .split('\n')
      .filter((line) => /^\s+at /.test(line))
      .filter((line) => line.includes('async-frames.test.ts') || line.includes('Promise.all'))
      .map((line) => line.split(`${__dirname}/`).join('').trim())
      // The position an eval's origin names is mapped by Jest's source-map support and not (yet) by Provino.
      .map((line) => line.replace(/(eval at \S+ \()[^)]*\)/, '$1<origin>)'))
  )
}

async function caught(run: () => Promise<unknown>): Promise<string[]> {
  try {
    await run()
  } catch (error) {
    return ours((error as Error).stack)
  }
  throw new Error('did not throw')
}

async function fail(): Promise<never> {
  await Promise.resolve()
  throw new Error('inner')
}

async function awaiter(): Promise<void> {
  await fail()
}

async function top(): Promise<void> {
  await awaiter()
}

async function throughAnonymous(): Promise<void> {
  await (async () => {
    await Promise.resolve()
    throw new Error('anonymous')
  })()
}

const object = {
  async run(): Promise<void> {
    await fail()
  },
}

class Box {
  async load(): Promise<void> {
    await fail()
  }

  static async make(): Promise<void> {
    await fail()
  }
}

async function many(): Promise<void> {
  await Promise.all([fail()])
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...parameters: string[]
) => (...args: unknown[]) => Promise<void>

/** Code made at run time that awaits what it is given: Jest's source-map support has no source for it. */
const made = new AsyncFunction('inner', 'await inner()')
// biome-ignore lint/security/noGlobalEval: the case is an awaiting frame of code made at run time
const evaluated = eval('(async function evald(inner) { await inner() })') as (
  inner: () => Promise<never>,
) => Promise<void>

afterAll(() => {
  writeFileSync(join(__dirname, 'frames.json'), `${JSON.stringify(frames, null, 2)}\n`)
})

test('the frames of each awaited error', async () => {
  frames['a chain of named async functions'] = await caught(top)
  frames['an anonymous async arrow'] = await caught(throughAnonymous)
  frames['an object method'] = await caught(() => object.run())
  frames['an instance method'] = await caught(() => new Box().load())
  frames['a static method'] = await caught(() => Box.make())
  frames['an await of Promise.all'] = await caught(many)
  frames['an await in a new AsyncFunction'] = await caught(() => made(fail))
  frames['an await in an evaluated async function'] = await caught(() => evaluated(fail))
})

describe('failures', () => {
  it('fails after awaiting a chain of named functions', async () => {
    await top()
  })

  it('fails after awaiting an anonymous function', async () => {
    await throughAnonymous()
  })

  it('fails after awaiting a method', async () => {
    await new Box().load()
  })

  it('logs from an awaited anonymous function', async () => {
    await (async () => {
      await Promise.resolve()
      console.error('logged')
    })()
  })
})
