const fs = require('node:fs')
const path = require('node:path')
const nodeTimers = require('node:timers')

// What each late callback read, one line each, written next to this file: a callback that never ran
// leaves no line. A bare read of the flag throws a ReferenceError where the global is gone.
const log = (label) => {
  fs.appendFileSync(path.join(__dirname, 'immediates.log'), `${label}: ${__SETUP_FLAG__}\n`)
}

globalThis.__SET_BY_LATE__ = 'set by the first file'

test('an earlier test', () => {
  expect(__SETUP_FLAG__).toBe('set by the setup file')
})

// The test ends before Node runs these: a framework's `act` queues its flush on the timers module's
// `setImmediate`, and what the flush calls queues more.
test('the last test leaves immediates behind', () => {
  nodeTimers.setImmediate(() => {
    log('immediate of node:timers')
    nodeTimers.setImmediate(() => {
      log('immediate queued by an immediate')
      setImmediate(() => log('global immediate queued by an immediate'))
    })
  })
  setImmediate(() => log('global immediate'))
})
