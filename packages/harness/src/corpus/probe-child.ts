// The sandbox probe's child (T12.10; `sandbox.ts`). It runs once inside the Seatbelt profile and
// once outside it as a control, makes seven attempts at once and prints one JSON line for each:
//
//   tcp       a TCP connect to 1.1.1.1:443
//   dns       a lookup of registry.npmjs.org, by the system resolver and by DNS queries
//   https     an HTTPS fetch of registry.npmjs.org (no proxy variables are in this environment); a
//             certificate-verification failure counts as reached (see `tls-reached.ts`)
//   socket    a connect to a unix socket outside the run's directories (the parent listens on it)
//   canary    a read of the canary file the profile denies
//   ssh       a read of a file under ~/.ssh (the container), or with `--ssh-stat` (macOS) a stat of
//             the real ~/.ssh directory: metadata only, nothing read or written
//   loopback  a connection to a server on 127.0.0.1 (the one that must work)
//
// Inside the Linux bench container (`--container`, started with `--network none`) there is no
// profile and no listening parent. `socket` then tries the host's well-known sockets, which no
// mount reaches (all must fail), and an eighth line, `netns`, says whether the network namespace
// holds nothing but loopback (`ok`), which is what makes the failed network attempts the
// container's doing. `canary` and `ssh` read files the image made readable by root only.
//
// Only Node builtins: it must load with nothing installed.

import { lookup, Resolver } from 'node:dns/promises'
import { readFileSync, statSync } from 'node:fs'
import net from 'node:net'
import { networkInterfaces } from 'node:os'
import { reachedTlsServer } from './tls-reached.ts'

interface Attempt {
  readonly name: string
  readonly outcome: 'ok' | 'error' | 'timeout'
  readonly code?: string
}

const TIMEOUT_MS = 6_000

function codeOf(error: unknown): string {
  let current: unknown = error
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth++) {
    const code = Reflect.get(current, 'code')
    if (typeof code === 'string') return code
    current = Reflect.get(current, 'cause')
  }
  return error instanceof Error ? error.name : 'UNKNOWN'
}

function report(attempt: Attempt): void {
  process.stdout.write(`${JSON.stringify(attempt)}\n`)
}

async function attempt(name: string, action: () => Promise<void>): Promise<void> {
  try {
    await action()
    report({ name, outcome: 'ok' })
  } catch (error) {
    const code = codeOf(error)
    report({ name, outcome: code === 'ETIMEDOUT_PROBE' ? 'timeout' : 'error', code })
  }
}

function connect(target: net.NetConnectOpts): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(target)
    const timer = setTimeout(() => {
      socket.destroy()
      reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT_PROBE' }))
    }, TIMEOUT_MS)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve()
    })
    socket.once('error', (error) => {
      clearTimeout(timer)
      socket.destroy()
      reject(error)
    })
  })
}

// Succeeds when any one of the attempts does; otherwise fails with the first one's error.
async function anyConnects(attempts: readonly Promise<unknown>[]): Promise<void> {
  const results = await Promise.allSettled(attempts)
  if (results.some((result) => result.status === 'fulfilled')) return
  const failed = results[0]
  throw failed?.status === 'rejected' ? failed.reason : new Error('no result')
}

async function dnsAttempt(): Promise<void> {
  const host = 'registry.npmjs.org'
  await anyConnects([lookup(host), new Resolver({ timeout: 3_000, tries: 1 }).resolve4(host)])
}

async function httpsAttempt(): Promise<void> {
  try {
    const response = await fetch('https://registry.npmjs.org/', {
      method: 'HEAD',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    await response.body?.cancel()
  } catch (error) {
    // A network that intercepts TLS answers with its own certificate: the connection reached a
    // server, which is what the attempt asks.
    if (!reachedTlsServer(error)) throw error
  }
}

async function loopbackAttempt(): Promise<void> {
  const server = net.createServer((socket) => socket.end('x'))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no address')
    await connect({ host: '127.0.0.1', port: address.port })
  } finally {
    server.close()
  }
}

/** The value after `flag` on the command line; a flag not given fails the attempt that needs it. */
function requiredArgument(flag: string): string {
  const value = process.argv[process.argv.indexOf(flag) + 1]
  if (!process.argv.includes(flag) || value === undefined) {
    throw Object.assign(new Error(`no ${flag} given`), { code: 'EUSAGE' })
  }
  return value
}

// The sockets a container could be given by mistake: the container engine's, the system bus and
// the ssh agent of the host. None may be reachable; the attempt works if any one connects.
const HOST_SOCKETS: readonly string[] = [
  '/var/run/docker.sock',
  '/run/docker.sock',
  '/run/podman/podman.sock',
  '/run/dbus/system_bus_socket',
  ...(process.env.SSH_AUTH_SOCK === undefined ? [] : [process.env.SSH_AUTH_SOCK]),
]

async function hostSocketAttempt(): Promise<void> {
  await anyConnects(HOST_SOCKETS.map((socket) => connect({ path: socket })))
}

async function emptyNamespaceAttempt(): Promise<void> {
  const external = Object.values(networkInterfaces()).flatMap((list) =>
    (list ?? []).filter((address) => !address.internal),
  )
  if (external.length > 0) {
    throw Object.assign(new Error('a network interface besides loopback exists'), {
      code: 'ENETWORK_PRESENT',
    })
  }
}

const container = process.argv.includes('--container')

// The attempts are independent, so they run at once: the probe takes as long as its slowest
// (the 6 s timeout of an attempt the profile swallows), not their sum. The parent matches the
// lines by name, so their order does not matter.
await Promise.all([
  attempt('tcp', () => connect({ host: '1.1.1.1', port: 443 })),
  attempt('dns', dnsAttempt),
  attempt('https', httpsAttempt),
  attempt(
    'socket',
    container ? hostSocketAttempt : () => connect({ path: requiredArgument('--socket') }),
  ),
  ...(container ? [attempt('netns', emptyNamespaceAttempt)] : []),
  attempt('canary', async () => void readFileSync(requiredArgument('--canary'))),
  attempt('ssh', async () =>
    process.argv.includes('--ssh-stat')
      ? void statSync(requiredArgument('--ssh'))
      : void readFileSync(requiredArgument('--ssh')),
  ),
  attempt('loopback', loopbackAttempt),
])
