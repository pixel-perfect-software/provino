// A forked worker that makes blocking transform-service requests over its extra stdio pipe (fd 4):
// the parent sends `{ requests }` over IPC, the child answers each in turn on its main thread and
// sends back the replies.
import { createPipeClient } from '@provino/rpc'

const client = createPipeClient({ fd: 4 })

process.on('message', (message: { requests: Parameters<typeof client.request>[0][] }) => {
  const replies = message.requests.map((request) => client.request(request))
  process.send?.({ replies })
})
process.send?.('ready')
