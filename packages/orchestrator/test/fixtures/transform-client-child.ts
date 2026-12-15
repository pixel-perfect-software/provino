// A forked worker that makes blocking transform-service requests over its extra stdio pipe (fd 4):
// the parent sends `{ requests }` over IPC, the child answers each in turn on its main thread and
// sends back the replies and how many reads came back `EAGAIN` (a non-blocking descriptor).
import { createPipeClient, nodePipeIo, type PipeIo } from '../../src/worker/transform-client.ts'

let again = 0
const io: PipeIo = {
  ...nodePipeIo,
  read(fd, into) {
    try {
      return nodePipeIo.read(fd, into)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EAGAIN') again++
      throw error
    }
  },
}
const client = createPipeClient({ fd: 4, io })

process.on('message', (message: { requests: Parameters<typeof client.request>[0][] }) => {
  const replies = message.requests.map((request) => client.request(request))
  process.send?.({ replies, eagain: again })
})
process.send?.('ready')
