// A setup file reaches a subpath the package's exports leave out too.
globalThis.fromSetup = require('foo/extra').which
