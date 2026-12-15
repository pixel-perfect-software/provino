// The main module of every forked or threaded worker: connect to the parent, load the worker
// entry (the coordinator passes it as `argv[2]` to a fork and in `workerData` to a thread), and
// hand it the port. Once the entry is done and the link has closed, the worker exits on purpose,
// so a handle a test leaked can't keep it alive, and a worker whose coordinator died doesn't
// linger. Importing this module starts a worker; nothing imports it.
import { once } from 'node:events'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { messagePortLink, processLink } from '@provino/rpc'
import type { WorkerPort } from '@provino/types'
import { flushStdio } from './stdio.ts'

// Variables the coordinator put in a fork's environment for Node's own startup (`startupEnv` of the
// forks transport: `NODE_COMPILE_CACHE`) are removed before anything loads: Node has read them
// already, and a test, or a process it starts, must not see one (Jest sets none). The name of the
// list is the one `transport/forks.ts` sets; the two nodes can't share it.
const startupNames = process.env.PROVINO_WORKER_STARTUP_ENV
if (isMainThread && startupNames !== undefined) {
  for (const name of startupNames.split(',')) delete process.env[name]
  delete process.env.PROVINO_WORKER_STARTUP_ENV
}

const entry: unknown = isMainThread ? process.argv[2] : (workerData as { entry?: unknown })?.entry
if (typeof entry !== 'string') throw new TypeError('The worker bootstrap needs an entry module URL')
if (!isMainThread && parentPort === null) throw new TypeError('A worker thread has no parentPort')

const port: WorkerPort =
  isMainThread || parentPort === null ? processLink(process) : messagePortLink(parentPort)
const closed = new Promise<void>((resolve) => port.onExit(() => resolve()))
const loaded: unknown = await import(entry)
const main = (loaded as { readonly default?: unknown }).default
if (typeof main !== 'function')
  throw new TypeError(`The worker entry ${entry} has no default-exported function`)

// A fork's channel is the pipe fd its argument names; a thread's are in its `workerData`.
const channels: unknown = isMainThread
  ? process.argv[3] === undefined
    ? undefined
    : JSON.parse(process.argv[3])
  : (workerData as { transformChannels?: unknown })?.transformChannels
await (main as (port: WorkerPort, channels?: unknown) => void | Promise<void>)(port, channels)
await closed
// A fork's link disconnects only after its last message is written.
if (isMainThread && process.connected) await once(process, 'disconnect')
await flushStdio()
process.exit(0)
