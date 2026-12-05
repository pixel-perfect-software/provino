// What a CommonJS module's own `module.require` is, and what it loads through it.
function attempt(read) {
  try {
    return read()
  } catch (error) {
    return `threw ${error && error.name}`
  }
}

module.exports = {
  typeofRequire: attempt(() => typeof module.require),
  sameAsRequire: attempt(() => module.require === require),
  ownProperty: attempt(() => Object.prototype.hasOwnProperty.call(module, 'require')),
  enumerable: attempt(() => Object.keys(module).includes('require')),
  // A UI library's scheduler reads Node's setImmediate this way, with the property name built at
  // run time so a bundler can't see the require.
  builtinThroughCall: attempt(
    () =>
      (module && module['require']).call(module, 'timers').setImmediate ===
      require('node:timers').setImmediate,
  ),
  siblingSameInstance: attempt(() => module.require('./sibling.cjs') === require('./sibling.cjs')),
  mockedModule: attempt(() => module.require('./mocked.cjs').which),
}
