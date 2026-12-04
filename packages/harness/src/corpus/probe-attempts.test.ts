// The probe child's https classification and ssh choice, without the network.
import assert from 'node:assert/strict'
import { test } from 'provino'
import { httpsAttempt, sshAttempt } from './probe-attempts.ts'

function withCode(code: string): Error {
  return Object.assign(new Error(code), { code })
}

test('an https failure with a denial code is an error, not a server reached', async () => {
  const error = new TypeError('fetch failed', { cause: withCode('EPERM') })
  await assert.rejects(
    httpsAttempt(() => Promise.reject(error)),
    error,
  )
})

test('an https certificate failure counts as reached, and a response works', async () => {
  const cert = new TypeError('fetch failed', { cause: withCode('SELF_SIGNED_CERT_IN_CHAIN') })
  await httpsAttempt(() => Promise.reject(cert))
  let cancelled = false
  await httpsAttempt(() =>
    Promise.resolve({
      body: {
        cancel: () => {
          cancelled = true
        },
      },
    }),
  )
  assert.equal(cancelled, true)
})

test('--ssh-stat stats the path and does not read it; without it the path is read', () => {
  const calls: string[] = []
  const io = {
    stat: (path: string) => calls.push(`stat ${path}`),
    read: (path: string) => calls.push(`read ${path}`),
  }
  sshAttempt(true, '/h/.ssh', io)
  sshAttempt(false, '/h/.ssh/canary', io)
  assert.deepEqual(calls, ['stat /h/.ssh', 'read /h/.ssh/canary'])
})
