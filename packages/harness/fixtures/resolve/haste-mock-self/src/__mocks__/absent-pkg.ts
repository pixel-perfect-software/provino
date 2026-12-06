// The mock of a package that isn't installed asks for its own name: nothing is found.
let found: string
try {
  require('absent-pkg')
  found = 'something'
} catch (error) {
  found = (error as Error).message.startsWith("Cannot find module 'absent-pkg'")
    ? 'nothing'
    : 'an error'
}

module.exports = { found }
