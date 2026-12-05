import { framesBelow, writeFrames } from './frames.ts'

const seen: Record<string, unknown> = {}
seen['the test file top level'] = framesBelow()
seen['Error.stackTraceLimit at the top level'] = Error.stackTraceLimit

describe('frames', () => {
  seen['a describe body'] = framesBelow()

  beforeAll(() => {
    seen.beforeAll = framesBelow()
  })

  beforeEach(() => {
    seen.beforeEach ??= framesBelow()
  })

  afterEach(() => {
    seen.afterEach ??= framesBelow()
  })

  test('a test body', () => {
    seen['a test body'] = framesBelow()
    seen['Error.stackTraceLimit in a test'] = Error.stackTraceLimit
  })

  test('an async test after an await', async () => {
    await Promise.resolve()
    seen['an async test after an await'] = framesBelow()
  })

  test('a module required from a test', () => {
    seen["a module's top level, required from a test"] = require('./loaded.ts').frames
  })

  test('a setTimeout callback', () =>
    new Promise<void>((resolve) => {
      setTimeout(() => {
        seen['a setTimeout callback'] = framesBelow()
        resolve()
      }, 0)
    }))
})

afterAll(() => {
  seen.afterAll = framesBelow()
  writeFrames(seen)
})
