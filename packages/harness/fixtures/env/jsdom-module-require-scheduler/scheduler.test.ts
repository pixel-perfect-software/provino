const scheduler = require('./scheduler.cjs') as {
  enqueueTask: (task: () => void) => void
  usesNodeTimers: () => boolean
}

test("a task the queue enqueues runs on Node's setImmediate, taken through module.require", async () => {
  await new Promise<void>((resolve) => {
    scheduler.enqueueTask(resolve)
  })
  expect(scheduler.usesNodeTimers()).toBe(true)
})
