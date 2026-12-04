// The https attempt's classification: a certificate-verification failure means the connection
// reached a TLS server, so it counts as reached (a leak inside the profile).
import assert from 'node:assert/strict'
import { test } from 'provino'
import { reachedTlsServer } from './tls-reached.ts'

function withCode(code: string): Error {
  return Object.assign(new Error(code), { code })
}

test('a certificate-verification failure in the cause chain means a TLS server was reached', () => {
  for (const code of [
    'SELF_SIGNED_CERT_IN_CHAIN',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'CERT_HAS_EXPIRED',
    'ERR_TLS_CERT_ALTNAME_INVALID',
  ]) {
    const error = new TypeError('fetch failed', { cause: withCode(code) })
    assert.equal(reachedTlsServer(error), true, code)
    assert.equal(reachedTlsServer(withCode(code)), true, code)
  }
})

test('a refusal, a timeout, a lookup failure or a non-error is not a TLS server reached', () => {
  for (const code of [
    'EPERM',
    'ECONNREFUSED',
    'ENOTFOUND',
    'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT',
  ]) {
    assert.equal(
      reachedTlsServer(new TypeError('fetch failed', { cause: withCode(code) })),
      false,
      code,
    )
  }
  assert.equal(reachedTlsServer(undefined), false)
  assert.equal(reachedTlsServer('SELF_SIGNED_CERT_IN_CHAIN'), false)
  assert.equal(reachedTlsServer(new Error('plain')), false)
})
