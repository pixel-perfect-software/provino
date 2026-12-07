// Each title is what the test saw, so the golden records it; an error is recorded by its class.
const probe = (read) => {
  try {
    return String(read())
  } catch (error) {
    return `throws ${error?.constructor?.name}`
  }
}

const path = require('node:path')

// jest-util as jest-environment-node loads it: its `initializeGarbageCollectionUtils` is what each
// environment's constructor calls with the configured mode.
const jestUtil = () =>
  require(
    require.resolve('jest-util', {
      paths: [path.dirname(require.resolve('jest-environment-node'))],
    }),
  )

// What a later initialization with `mode` returns, and the warnings it prints, each on one line.
const initialize = (mode) => {
  const lines = []
  const original = console.warn
  console.warn = (...args) => {
    lines.push(
      args
        .join(' ')
        .split('\n')
        .map((line) => line.trim())
        .join(' / '),
    )
  }
  try {
    const current = jestUtil().initializeGarbageCollectionUtils(globalThis, mode)
    return `${current}, warns ${lines.length === 0 ? 'none' : lines.join(' | ')}`
  } finally {
    console.warn = original
  }
}

test(`the deletion mode on the global: ${probe(() => globalThis[Symbol.for('$$jest-deletion-mode')])}`, () => {})
test(`initializing with 'on' keeps: ${probe(() => initialize('on'))}`, () => {})
test(`initializing with 'soft' keeps: ${probe(() => initialize('soft'))}`, () => {})
