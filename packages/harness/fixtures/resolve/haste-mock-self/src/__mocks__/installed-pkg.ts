// A manual mock that wraps the package it stands in for: its own require gets the real one.
const real = require('installed-pkg') as { readonly who: string }

module.exports = { who: `mock over ${real.who}` }
