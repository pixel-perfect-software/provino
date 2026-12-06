// Requires the mocked module while it loads: the require cycle the factory starts.
const seen = require('./config.cjs')
const keysWhenSeen = Object.keys(seen)
exports.seenConfig = seen
exports.seenKeys = keysWhenSeen
exports.name = 'impl'
