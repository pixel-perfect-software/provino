// A shim that re-exports its platform file: only the `.ios` file can answer `./Platform`.
// biome-ignore lint/correctness/useImportExtensions: the extensionless specifier is the case under test
module.exports = require('./Platform')
