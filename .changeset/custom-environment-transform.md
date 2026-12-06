---
'provino': patch
'@provino/dialect-jest': patch
'@provino/orchestrator': patch
'@provino/types': patch
---

Under `provino jest`, a project's own `testEnvironment` (a path under the root, in the config or in a `@jest-environment` docblock) is now loaded through the project's transform, as Jest loads it: the environment and the project files it requires may use TypeScript, Flow or JSX that only the transform handles. Before, it was imported as it is, so an environment that required such a file failed every test file of the project with a SyntaxError, even files whose docblock picked another environment. An environment from `node_modules` still loads as it is. An environment's `prepare` gets a second argument, `EnvironmentPrepareContext`, whose `importProjectModule` does this.
