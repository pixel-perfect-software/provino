---
"@provino/transform": patch
"@provino/dialect-jest": patch
"provino": patch
---

Run a ts-jest project's TypeScript and JavaScript through Provino's own Oxc pipeline by default, so ts-jest and TypeScript are never loaded for it. The tsconfig options ts-jest would have used decide the output; a rule that needs ts-jest (Babel after TypeScript, AST transformers, another compiler, hooks, raw JSX, `esModuleInterop` off), and any one file Oxc can't reproduce (standard decorators, `export =` beside imports, merged namespaces, ambient const enums, decorator metadata over an imported enum or alias), still go to ts-jest, which loads once at the first such file. Type errors are no longer reported for the files Provino compiles. `"provino": { "tsJest": "run" }` in the nearest `package.json` keeps ts-jest for the whole project; any other value is a config error.

Legacy decorators no longer import a helper package that no install holds: the helpers are written into the compiled file, for every project that uses `experimentalDecorators`.
