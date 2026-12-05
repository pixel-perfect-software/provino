const scheduler = require('./scheduler.cjs') as {
  enqueueTask: (task: () => void) => void
  usesNodeTimers: () => boolean
}

test('a task the queue enqueues runs', async () => {
  await new Promise<void>((resolve) => {
    scheduler.enqueueTask(resolve)
  })
})

test("the queue took Node's setImmediate through module.require", () => {
  expect(scheduler.usesNodeTimers()).toBe(true)
})
