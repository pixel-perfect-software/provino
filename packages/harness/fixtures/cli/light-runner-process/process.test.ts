// What `process` a test file sees: each title holds what the file saw as it loaded.
import nodeProcess from 'node:process'
import { styleText } from 'node:util'

process.env.LIGHT_RUNNER_FIXTURE_VARIABLE = 'set through the global process'
const reached = nodeProcess.env.LIGHT_RUNNER_FIXTURE_VARIABLE
delete process.env.LIGHT_RUNNER_FIXTURE_VARIABLE

// An empty FORCE_COLOR forces colour in Node's own detection, which reads the worker's process.
const before = process.env.FORCE_COLOR
process.env.FORCE_COLOR = ''
const styled = styleText('red', '-')
if (before === undefined) delete process.env.FORCE_COLOR
else process.env.FORCE_COLOR = before

test(`the global process is node:process: ${globalThis.process === nodeProcess}`, () => {})

test(`a variable set on the global process reaches node:process: ${JSON.stringify(reached)}`, () => {})

test(`an empty FORCE_COLOR on the global process reaches styleText: ${JSON.stringify(styled)}`, () => {})
