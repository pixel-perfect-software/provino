// Two of the probe child's attempts, apart from it so a test can call them without the network or
// the filesystem: the https attempt's classification of a failed fetch, and the ssh attempt's
// choice between a stat (macOS: metadata only) and a read (the container). Only Node builtins
// (none needed): the probe's child loads this with nothing installed.

import { reachedTlsServer } from './tls-reached.ts'

/**
 * Makes the https request with `request` and settles as the attempt does: it resolves when the
 * request worked or failed with a certificate-verification error (a network that intercepts TLS
 * answers with its own certificate, so the connection reached a server), and rejects with the
 * original error for every other failure.
 */
export async function httpsAttempt(request: () => Promise<{ body?: unknown }>): Promise<void> {
  try {
    const response = await request()
    const body = response.body
    if (typeof body === 'object' && body !== null && 'cancel' in body) {
      const cancel = Reflect.get(body, 'cancel')
      if (typeof cancel === 'function') await Reflect.apply(cancel, body, [])
    }
  } catch (error) {
    if (!reachedTlsServer(error)) throw error
  }
}

/** What the ssh attempt touches `path` with: `stat` with `--ssh-stat`, else a read. */
export function sshAttempt(
  statOnly: boolean,
  path: string,
  io: { readonly stat: (path: string) => unknown; readonly read: (path: string) => unknown },
): void {
  if (statOnly) io.stat(path)
  else io.read(path)
}
