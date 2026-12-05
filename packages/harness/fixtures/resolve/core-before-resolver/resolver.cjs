// Delegates every request to the default resolver but a core module's: a request for one that
// reaches it throws, so it fails the test that made it.
const { isBuiltin } = require('node:module')
module.exports = (path, options) => {
  if (isBuiltin(path)) throw new Error('custom resolver was asked for the core module ' + path)
  return options.defaultResolver(path, options)
}
