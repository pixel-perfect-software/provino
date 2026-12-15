// A worker thread that makes blocking transform-service requests over a port and a shared integer
// and posts the replies to its parent.
import { type MessagePort, parentPort, workerData } from 'node:worker_threads'
import { createPortClient } from '../../src/worker/transform-client.ts'

const data = workerData as {
  port: MessagePort
  signal: Int32Array
  sliceMs: number
  requests: Parameters<ReturnType<typeof createPortClient>['request']>[0][]
}
const client = createPortClient({ port: data.port, signal: data.signal, sliceMs: data.sliceMs })
parentPort?.postMessage(data.requests.map((request) => client.request(request)))
