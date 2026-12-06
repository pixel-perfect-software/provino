// Registers its flag on the shared registry as it loads, as a command-line package does.
const { program } = require('flag-registry') as {
  readonly program: { readonly flags: readonly string[]; option(flag: string): unknown }
}

program.option('--color')

module.exports = program
