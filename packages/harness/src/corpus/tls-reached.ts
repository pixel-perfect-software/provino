// Whether a failed HTTPS attempt got as far as a TLS server. Node's fetch (undici) wraps the
// socket error in a `cause` chain, and a certificate-verification failure there means the TCP
// connection and the handshake reached a server: a machine whose network intercepts TLS fails
// this way outside the sandbox, and inside it that is a leak. No imports: the probe's child loads
// this with nothing installed.

const CERTIFICATE_CODES: ReadonlySet<string> = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REVOKED',
  'CERT_SIGNATURE_FAILURE',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH',
  'INVALID_PURPOSE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
])

/** True when an error, or a `cause` of it, is a certificate-verification failure. */
export function reachedTlsServer(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 6 && typeof current === 'object' && current !== null; depth++) {
    const code = Reflect.get(current, 'code')
    if (typeof code === 'string' && CERTIFICATE_CODES.has(code)) return true
    current = Reflect.get(current, 'cause')
  }
  return false
}
