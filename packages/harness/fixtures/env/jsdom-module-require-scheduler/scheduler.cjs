// A UI library's act() queue, as its CommonJS development build writes it: Node's setImmediate
// through the module's own `module.require` (the name built at run time, so a bundler sees no
// require), and a MessageChannel only when that throws.
var enqueueTaskImpl = null

function enqueueTask(task) {
  var requireString
  if (enqueueTaskImpl === null) {
    try {
      requireString = ('require' + Math.random()).slice(0, 7)
      enqueueTaskImpl = (module && module[requireString]).call(module, 'timers').setImmediate
    } catch (_error) {
      enqueueTaskImpl = function (callback) {
        var channel = new MessageChannel()
        channel.port1.onmessage = callback
        channel.port2.postMessage(undefined)
      }
    }
  }
  return enqueueTaskImpl(task)
}

module.exports = {
  enqueueTask,
  usesNodeTimers: () => enqueueTaskImpl === require('node:timers').setImmediate,
}
