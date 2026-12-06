// A sibling the test loads through its own `require` and through `createRequire`.
module.exports = { moduleClass: require('node:module'), id: Symbol('dep') }
