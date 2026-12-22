# @provino/loader

## 1.0.0-rc.1

### Patch Changes

- 15e2bf5: Newer versions of the packages Provino runs on: Oxc 0.163.0 (parser and transform), oxc-resolver 11.25.0, magic-string 1.5.0 and es-module-lexer 3.0.6, and, in the Jest add-on, Babel 7.29.19. A run behaves as before.
- 665f4e8: A test file run by `provino jest` can import the test API from an installed `provino` again (`import { describe, expect, it } from 'provino'`). In 1.0.0-rc.0 it failed with `Must use import to load ES Module`, because each test file's own context refused Provino's package as it refuses any untransformed ES module.
- Updated dependencies [15e2bf5]
- Updated dependencies [665f4e8]
  - @provino/resolver@1.0.0-rc.1
  - @provino/transform@1.0.0-rc.1
  - @provino/types@1.0.0-rc.1
  - @provino/policy@1.0.0-rc.1

## 1.0.0-rc.0

### Patch Changes

- d6f000d: The loader can read a project's Jest transformers' output through a transform service instead of loading them in each worker, and builds the service's project side (the resolver and the prefetch walk).
- d6f000d: A project's Jest transformers now load once a run, in a thread of the coordinator that transforms for every worker and reads ahead in the order the files will run, instead of once in every worker. A service that stops makes the workers transform on their own, with one warning line.
- f447b25: Under `provino jest`, a project's own `testEnvironment` (a path under the root, in the config or in a `@jest-environment` docblock) is now loaded through the project's transform, as Jest loads it: the environment and the project files it requires may use TypeScript, Flow or JSX that only the transform handles. Before, it was imported as it is, so an environment that required such a file failed every test file of the project with a SyntaxError, even files whose docblock picked another environment. An environment from `node_modules`, or one written as an `.mjs` file, still loads as it is, so its stack frames are its own lines. Under `coverageProvider: 'v8'`, what the environment runs of a project file counts for no test, as under Jest. An environment's `prepare` gets a second argument, `EnvironmentPrepareContext`, whose `importProjectModule` does this.
- 28f6ca2: `import()` converts its specifier to a string first, as Node and Jest do, so `import(new URL(...))` and `import(pathToFileURL(...))` load the module they name instead of failing with `specifier.startsWith is not a function`, and `import()` of a Symbol rejects with a `TypeError`.
- 017bf4a: `import()` that the loader's source rewrite can't see now loads its module. An `import()` with a computed specifier (`import(url)`, a template with a substitution) counts as a dynamic import, so a CommonJS file takes the rewrite and a file whose only module syntax is such a call runs in module form. Under `--experimental-vm-modules`, a module whose code names `import` and `eval` or `Function` is compiled with an import callback, so an `import()` inside `eval` or `new Function` loads through the module registry of the test file whose code made the call (a call a file leaves behind uses that file's registry, never a later file's), where it failed with `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`. The module it returns holds the exports' values as of each `import()`, not live bindings. `TransformRecord` gains `hasDynamicImport`, and the transform cache's entry format moves to version 3 (older entries read as misses).
- c38ab86: `provino jest` follows a project's `haste.defaultPlatform` and `haste.platforms` as Jest does: a specifier without an extension tries every module file extension with the default platform (`Button.ios.ts`), then with `native` when `platforms` lists it, then the plain file. A React Native preset's shim that re-exports its platform file (`Platform.js` requiring `./Platform`) now reaches `Platform.ios.js` instead of itself, and a package under `node_modules` that the transform takes follows the same order. A project without platforms resolves as before.
- e6d8b83: `provino jest` now honours a Jest config's `runner: 'jest-light-runner'` (and `'jest-light-runner/child-process'`): each test file is imported with Node's own `import()`, as that runner does, so packages resolve with Node's conditions and interop, a package's `"type"` decides its module format, an ES-only package with top-level await loads, test titles built from a function's source keep its text, and no test or hook times out, not even one given its own timeout (the global `jest` has no `setTimeout` there, as in that runner). Setup files run once per worker, a setup file whose default export is a function has it called, hooks a setup file registers are dropped, a snapshot serializer a setup file adds applies to every test file, and a setup file that throws fails its test file while the next file sets the worker up again, as that runner does; a watch run starts such a project's workers fresh (with `--detectOpenHandles` too; with `-i` the files run in Provino's own process, as that runner runs them in Jest's), and the shared-state warning of isolation `none` stays quiet for it. Any other custom `runner` now fails with an error that names it, for a project that runs (one left out by `--selectProjects` or `--ignoreProjects` is not checked, and `--listTests` lists its files), instead of being ignored, and the Jest config keys Provino reads but does not apply yet (`automock`, `resetModules`, `unmockedModulePathPatterns`, `errorOnDeprecated`, `sandboxInjectedGlobals`, `runtime`, a non-circus `testRunner`) now warn when a project sets them.
- dda2d14: Under `provino jest`, a project's own stack walk meets none of Provino's frames below its code, as it meets none of Jest's once it drops `node_modules/jest*`: a dev warning that appends the first frame it keeps ("called from …") no longer names a frame of the runner. That holds for a Provino installed from the registry, linked or vendored. The worker's `Error.stackTraceLimit` is 100, as Jest's is. Two new policy keys carry it, `ModulePolicy.stackRunnerFrames` and `OrchestratorPolicy.stackTraceLimit`; native and Vitest runs keep every frame and the process's own limit. An inline snapshot written through a custom matcher still lands where Jest writes it.
- b34eee9: Under `provino jest`, the first line of an error's stack is `<name>: <message>`, as Jest writes it: `new Error('').stack` starts `Error: ` (it was `Error`), an error whose `name` was emptied reads `Error: <message>`, and Node's own coded errors no longer carry `[ERR_X]` after their name. A new policy key carries it, `ModulePolicy.stackHeader`; native and Vitest runs keep Node's header.
- 79e68c8: A module of a package evaluated per test file that requires a file of its own package through a computed path (`name + '/src/plugin.js'`), which the import scan can't follow, now gets that file's per-file copy too, as Jest's per-file registry gives it. Before, it got the worker's shared copy, so state the sibling kept (a cache saying the package had initialised) carried over from the first file while the objects beside it were fresh, and the second file failed. Only the file that edge loads becomes per file; a computed require of another package keeps that package shared.
- d4b4cc2: A `realm` file registry now runs the file's modules in the file's own vm context (`FileRegistryOptions.context`) instead of throwing `LOADER_NOT_IMPLEMENTED`. Every `node_modules` package the file loads is evaluated in that context, once per file; a JSON module is parsed with the context's `JSON`; the builtin `vm` is Node's own. Builtins and `.node` addons stay shared by the worker. No dialect selects the tier yet.
- 111164d: A Jest project at the `realm` tier does less work per test file: a module's `require` no longer makes Node's own `require` of the module's path each time the module is evaluated. `require.cache`, `require.extensions` and `require.resolve.paths` give the same values as before.
- 0104a9b: A test file no longer fails to load because an earlier file in the same worker made a run-time `require` from a shared module. The module's next link walked every edge it had cached, run-time ones included, so an edge to a file that a virtual mock answered and a test then deleted failed every later file with `ENOENT`, and so did an edge to a file that failed to transform. Under the `realm` tier this hit every file after the first; under `registry` it hit an `import()` after `jest.resetModules()`. A later link now walks only the module's static imports and requires. A run-time edge fails only if it runs again, and a static dep that failed to transform is tried again at the next link, so a watch run recovers once the file is fixed.
- efa4b06: `provino jest` runs each test file in a vm context of its own, as jest-environment-node does, so a test's `require('vm')` is Node's own and code a project runs through `vm.runInThisContext` reaches the worker's main context. There is no opt-out: no Jest config key or flag selects another tier, and a project on jest-light-runner still runs at isolation `none`. Native and Vitest projects run as before. The `vmThisContext` key is removed from the `provino/node` module policy, since nothing builds an outer context any more. A custom Jest environment with no `getVmContext` fails only its own file, with Jest's text.
- 5ff51fb: `require.resolve` of a builtin answers the name as written (`fs` stays `fs`, `node:fs` stays `node:fs`), as Node and Jest do. Under `provino jest`, `require('module')` is a class extending Node's `Module` whose `createRequire` loads through the test file's module registry (a module it loads is the one the file's own `require` gives, and a mock applies through it), and `require.resolve.paths` answers as Jest's does: `null` for a builtin, the file's directory for a relative name, else each directory up from the file's with each of `moduleDirectories`. A new `ModulePolicy.moduleBuiltin` key selects the class; native and Vitest projects keep Node's own `module`.
- c5cebc5: A stack read while code has set `Error.prepareStackTrace` to `undefined` or `null` for a moment (as a UI library's development build does around its component-stack read) is still source-mapped, so a dev warning's component frame and such a stack point at the line and column in the file as written, as under Jest. A formatter of the code's own still gets V8's structured call sites. One difference from Jest stays: after setting it to `undefined`, reading `Error.prepareStackTrace` back gives Provino's formatter, not `undefined`.
- 6890dab: For ts-jest (29.4), babel-jest (29.7 and 30.5), @swc/jest (0.2.39 and later 0.2 releases) and esbuild-jest (0.5.0), Provino now makes a file's transform cache key itself, from the inputs the transformer's output depends on, so a warm run never loads the project's transformer: ts-jest's TypeScript compiler is not built, and babel-jest, @swc/jest and esbuild-jest are not required. The key covers the file, the transformer's options and the Jest config, the versions of the transformer and of what it drives, the environment variables it reads, its config files (the tsconfig and its `extends` chain, Babel's root and relative configs and browserslist's, `.swcrc`, a JavaScript config read for its local requires, relative paths and `process.env` names), and, for ts-jest without `isolatedModules`, the import closure of the file, so an edit to a type-only file two imports away still misses. An input Provino can't decide (a config that reads `process.env` by a computed name, a missing file, a release line it hasn't read) makes it load the transformer and call its own `getCacheKey`, as before; any other transformer is loaded and called as before. The transformer is loaded at the first file that misses. Entries made by earlier releases are not read again and age out of the cache. Watch mode drops what the key read when a file changes (`ModuleTransformer.forget`).
- a06ba3c: Under `provino jest`, code a test runs with `vm.runInThisContext` (or `vm.Script#runInThisContext`, or `vm.compileFunction` without a `parsingContext`) now meets the test's own `ArrayBuffer` and `Uint8Array` (it already met its `Buffer`), as Jest's test context shares its main context's: a `Uint8Array` the test made passes `instanceof Uint8Array` there, and one made there passes it in the test. The context's own error classes also take the worker's errors, so a failed `require` caught by such code is an `Error` there, as Jest's runner-made error is in its main context; an error the context's own code throws is still its own class's, and an `Error` made there is still not the test's `Error`. The other typed arrays and intrinsics stay the context's own, so code there that mixes them with the shared classes (an `Int32Array`'s buffer as an `ArrayBuffer`, a `Uint8Array` as an `Object`) sees two realms where Jest's main context is one, and an `Error` the test made is an `Error` there, where Jest gives false: both declared differences. Native and Vitest projects keep Node's `vm`.
- e07ddb8: Under `provino jest`, code a test runs with `vm.runInThisContext` (or `vm.Script#runInThisContext`, or `vm.compileFunction` without a `parsingContext`) now uses the test's own `WebAssembly`. A `WebAssembly.Memory` made there, by the constructor or exported by a module it instantiates, passes `instanceof WebAssembly.Memory`, and its `buffer` passes `instanceof ArrayBuffer`, in the test and there, as in Jest, where the main context is one realm. Two differences from Jest, both declared: what `WebAssembly` returns there (`WebAssembly.instantiate(bytes)`'s promise and result, its `instance`, and the arrays from `WebAssembly.Module.exports` and `customSections`) is no longer an `instanceof` that context's `Promise`, `Object` or `Array` (`Array.isArray` still holds); and `vm.runInThisContext('WebAssembly')` is the test's `WebAssembly`, so a `jest.spyOn(WebAssembly, 'instantiate')` in the test reaches code run there, where Jest's does not. The other intrinsics stay the context's own, so code there that mixes them with the shared classes (an `Int32Array`'s buffer as an `ArrayBuffer`, a `Uint8Array` as an `Object`) still sees two realms where Jest's main context is one. Native and Vitest projects keep Node's `vm`.
- Updated dependencies [c3a230c]
- Updated dependencies [8495983]
- Updated dependencies [542f3f4]
- Updated dependencies [2158688]
- Updated dependencies [d6f000d]
- Updated dependencies [d6f000d]
- Updated dependencies [8e66090]
- Updated dependencies [2928bc3]
- Updated dependencies [4f3139c]
- Updated dependencies [b167971]
- Updated dependencies [f447b25]
- Updated dependencies [f27aa18]
- Updated dependencies [017bf4a]
- Updated dependencies [525ed98]
- Updated dependencies [088dffb]
- Updated dependencies [c38ab86]
- Updated dependencies [e6d8b83]
- Updated dependencies [0414817]
- Updated dependencies [dda2d14]
- Updated dependencies [60ccaed]
- Updated dependencies [84a4a4a]
- Updated dependencies [b34eee9]
- Updated dependencies [c334a43]
- Updated dependencies [1ed4b05]
- Updated dependencies [d642848]
- Updated dependencies [d941885]
- Updated dependencies [f6b6be1]
- Updated dependencies [be61d22]
- Updated dependencies [e9f7148]
- Updated dependencies [efa4b06]
- Updated dependencies [5ff51fb]
- Updated dependencies [7869515]
- Updated dependencies [6890dab]
- Updated dependencies [d6f000d]
- Updated dependencies [fc01ea3]
- Updated dependencies [fab9643]
- Updated dependencies [845fc0f]
  - @provino/types@1.0.0-rc.0
  - @provino/policy@1.0.0-rc.0
  - @provino/transform@1.0.0-rc.0
  - @provino/resolver@1.0.0-rc.0

## 0.1.0

### Patch Changes

- 4a3ad73: A dependency that Node loads itself (an ES module in `node_modules`) can import a subpath of a package with no `exports` map without its extension, as `import { NextResponse } from 'next/server'` does: the worker resolves it as `require` would. Before, the test file failed to load with "Cannot find module … Did you mean to import …?".
- b4b4581: A native ES module that names `module` (an entry point bundled to CommonJS that checks `require.main === module`) no longer throws `ReferenceError: module is not defined`: it gets a `module` object of its own, so the check is false when the file is imported.
- 514f338: A native config takes a `define` key: compile-time replacements in the project's own modules, as a bundler's `define` makes them, so a module that reads `import.meta.env.DEV` or `process.env.NODE_ENV` runs without the runner emulating a bundler.
- cfb5974: A native project can import an asset or a style file. `import logo from './logo.svg'` is the file's URL as a Vite dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside the project root), a `.css` or `.scss` import is an empty module, and a `*.module.css` import is an object that answers each name with itself. `?raw` imports the file's text and `?url` its URL. A `mock()` of the file still wins, so does a transform the project configures for it, and a dependency's own asset or stylesheet import works too. Projects on the Jest or Vitest dialect are unchanged.
- f8d64af: A native project evaluates a `node_modules` package again in each later file of a worker when its first load read the file's window or test globals, or added or replaced a key of the global, as Jest does with its per-file registry. Before, every package Node loaded itself was shared by all the files of a worker, so `@testing-library/dom`, which builds `screen` over `document.body` as it loads, searched the first jsdom file's body from the second file on: every `screen` query failed while `within(document.body)` passed, and a React suite went red on a CI runner with fewer cores than the developer's machine. The same holds for a package that adds a key to the global as it loads (the environment's restore took it away after the first file). The first run learns which packages these are and remembers them for the next run. A package that reads and writes nothing per file stays shared by the worker.
- a0569b8: `provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
- d0821a2: An `import()` with a query string (`./x.ts?v`) reads the file without it, each URL its own module; `import()` of a `data:` URL, or of a scheme a `module.registerHooks` hook serves, loads as Node loads it.
- 6002b7a: A syntax error in a module the loader runs is a `SyntaxError`, as Node gives it, with the parser's message and position, and the transform's error as its `cause`. `TransformError.parse` says when a transform failure is the parser's report of a syntax error.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- 9cf3a32: A cold cache no longer leaves a worker with some packages shared that a warm run evaluates per file: everything a package learned as per-file imports is evaluated per file too, whatever else loaded it first, so a test that passes on a warm cache no longer hangs on a cold one.
- 9d2fa14: A test run with a warm cache now evaluates per file only what a cold run does, so warm runs are faster and match cold ones. A dependency that a package evaluated per file shares with a shared package (`react` under a component library, beside a testing library that reads `document` as it loads) is evaluated once per worker again, instead of in every test file.
- 59a0eee: The first test file to load a package with a `browser` build (Emotion under jsdom, through MUI) now gets the environment's build from that first load, as later files and Jest do, rather than Node's build alongside it.
- 19fa8ff: A `node_modules` package evaluated again in each file of a worker (its first load read the file's window or test globals, or wrote a global) is now handled in three more cases. Under `--pool inline`, or several projects run in band, a later worker in the same process evaluates per file what an earlier worker learned, where it used to get the copy Node had evaluated for the earlier worker's file. An ES-module-only dependency that such a package's load evaluated follows it, as a CommonJS one already did, even when a shared package imports it too. A package whose module graph has top-level await, which no load can watch, is evaluated once in the first file that loads it and again in every later file, and a test file or helper that imports it now waits for it, also when the await is in another package it imports. A later worker in the same process also evaluates per file, from its second file, a package an earlier worker loaded without learning anything about it (a node project's worker before a jsdom one's), instead of keeping the copy made for the earlier worker's environment.
- e33f3ad: A CommonJS test or module can call `import()`: it loads through the file's own module registry, where it used to throw `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`. `import.meta` has no prototype, as Node's, and `import.meta.resolve` answers a relative, absolute or `file:` specifier it can't find with the URL it names, as Node does (a missing package still throws). The loader's semantics are now checked against native Node, case by case (live bindings, cycles, top-level await, `import.meta`, `import()`, `require(esm)`, `__esModule` under both interops, JSON, a shared `.node` addon, `require.cache`, re-evaluation after a failure); the differences that remain are listed as divergences. The test runtime costs less per test (about 7 µs to 5 µs for an empty test with three hooks): the test context's keys are plain properties, as Vitest's are, so they are now writable.
- dbb0604: A failure's stack frames point at the line and column of the test file as written, as Jest's do. They used to point into the code Provino ran (the transform's output with its imports moved and rewritten, or a Jest transformer's such as `@swc/jest`), so a frame below a file's imports could be many lines off. The worker now maps every frame in a module the loader compiled through that module's source map, the first line included, and so do `--detectOpenHandles`' creating stacks and their code frames.
- 8bdbeff: Provino runs tests under Yarn Plug'n'Play. Every worker failed to start there because the transform pipeline and the resolver read the Oxc packages' versions with `module.findPackageJSON`, which resolves a bare name with Node's built-in lookup and never asks Yarn's loader. They now resolve each `package.json` the way their own imports are resolved. The loader's fallback for a shared external's subpath import finds a package's `package.json` the same way. A package that stops exporting `./package.json` keeps its version in the cache key. A worker whose start fails now reports that error for each file (once, not also as an unhandled error of the run), where it used to say only "The worker finished <file> without reporting its result".
- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
- Updated dependencies [22f6272]
- Updated dependencies [ad3db57]
- Updated dependencies [f8d64af]
- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [a0569b8]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [021f020]
- Updated dependencies [6002b7a]
- Updated dependencies [26b1b86]
- Updated dependencies [ce31acb]
- Updated dependencies [ba5e5f7]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
- Updated dependencies [a9571da]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [ddb10bf]
- Updated dependencies [646c3e3]
- Updated dependencies [646c3e3]
- Updated dependencies [4534450]
- Updated dependencies [475232b]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [14850e9]
- Updated dependencies [7a650ed]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [d015c8e]
- Updated dependencies [a602762]
- Updated dependencies [519a96a]
- Updated dependencies [dd8b08f]
- Updated dependencies [cffb867]
- Updated dependencies [5713e8e]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d43672a]
- Updated dependencies [feb5543]
- Updated dependencies [d464f91]
- Updated dependencies [133727f]
- Updated dependencies [a56ca80]
- Updated dependencies [3872fb2]
- Updated dependencies [6186141]
- Updated dependencies [fe9ad4f]
- Updated dependencies [a2764b2]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [26ed357]
- Updated dependencies [30b872f]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
- Updated dependencies [beec654]
- Updated dependencies [4f255d8]
- Updated dependencies [40d09d1]
- Updated dependencies [a21fdff]
- Updated dependencies [8bdbeff]
  - @provino/policy@0.1.0
  - @provino/transform@0.1.0
  - @provino/types@0.1.0
  - @provino/resolver@0.1.0

## 0.1.0-rc.17

### Patch Changes

- @provino/policy@0.1.0-rc.17
  - @provino/resolver@0.1.0-rc.17
  - @provino/transform@0.1.0-rc.17
  - @provino/types@0.1.0-rc.17

## 0.1.0-rc.16

### Patch Changes

- 19fa8ff: A `node_modules` package evaluated again in each file of a worker (its first load read the file's window or test globals, or wrote a global) is now handled in three more cases. Under `--pool inline`, or several projects run in band, a later worker in the same process evaluates per file what an earlier worker learned, where it used to get the copy Node had evaluated for the earlier worker's file. An ES-module-only dependency that such a package's load evaluated follows it, as a CommonJS one already did, even when a shared package imports it too. A package whose module graph has top-level await, which no load can watch, is evaluated once in the first file that loads it and again in every later file, and a test file or helper that imports it now waits for it, also when the await is in another package it imports. A later worker in the same process also evaluates per file, from its second file, a package an earlier worker loaded without learning anything about it (a node project's worker before a jsdom one's), instead of keeping the copy made for the earlier worker's environment.
- 8bdbeff: Provino runs tests under Yarn Plug'n'Play. Every worker failed to start there because the transform pipeline and the resolver read the Oxc packages' versions with `module.findPackageJSON`, which resolves a bare name with Node's built-in lookup and never asks Yarn's loader. They now resolve each `package.json` the way their own imports are resolved. The loader's fallback for a shared external's subpath import finds a package's `package.json` the same way. A package that stops exporting `./package.json` keeps its version in the cache key. A worker whose start fails now reports that error for each file (once, not also as an unhandled error of the run), where it used to say only "The worker finished <file> without reporting its result".
- Updated dependencies [7a650ed]
- Updated dependencies [519a96a]
- Updated dependencies [feb5543]
- Updated dependencies [40d09d1]
- Updated dependencies [8bdbeff]
  - @provino/types@0.1.0-rc.16
  - @provino/policy@0.1.0-rc.16
  - @provino/transform@0.1.0-rc.16
  - @provino/resolver@0.1.0-rc.16

## 0.1.0-rc.15

### Patch Changes

- a0569b8: `provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
- Updated dependencies [a0569b8]
- Updated dependencies [d43672a]
- Updated dependencies [beec654]
  - @provino/transform@0.1.0-rc.15
  - @provino/types@0.1.0-rc.15
  - @provino/policy@0.1.0-rc.15
  - @provino/resolver@0.1.0-rc.15

## 0.1.0-rc.14

### Patch Changes

- f8d64af: A native project evaluates a `node_modules` package again in each later file of a worker when its first load read the file's window or test globals, or added or replaced a key of the global, as Jest does with its per-file registry. Before, every package Node loaded itself was shared by all the files of a worker, so `@testing-library/dom`, which builds `screen` over `document.body` as it loads, searched the first jsdom file's body from the second file on: every `screen` query failed while `within(document.body)` passed, and a React suite went red on a CI runner with fewer cores than the developer's machine. The same holds for a package that adds a key to the global as it loads (the environment's restore took it away after the first file). The first run learns which packages these are and remembers them for the next run. A package that reads and writes nothing per file stays shared by the worker.
- Updated dependencies [f8d64af]
  - @provino/policy@0.1.0-rc.14
  - @provino/resolver@0.1.0-rc.14
  - @provino/transform@0.1.0-rc.14
  - @provino/types@0.1.0-rc.14

## 0.1.0-rc.13

### Patch Changes

- Updated dependencies [ad3db57]
  - @provino/types@0.1.0-rc.13
  - @provino/policy@0.1.0-rc.13
  - @provino/resolver@0.1.0-rc.13
  - @provino/transform@0.1.0-rc.13

## 0.1.0-rc.12

### Patch Changes

- Updated dependencies [22f6272]
  - @provino/types@0.1.0-rc.12
  - @provino/policy@0.1.0-rc.12
  - @provino/resolver@0.1.0-rc.12
  - @provino/transform@0.1.0-rc.12

## 0.1.0-rc.11

### Patch Changes

- 514f338: A native config takes a `define` key: compile-time replacements in the project's own modules, as a bundler's `define` makes them, so a module that reads `import.meta.env.DEV` or `process.env.NODE_ENV` runs without the runner emulating a bundler.
- cfb5974: A native project can import an asset or a style file. `import logo from './logo.svg'` is the file's URL as a Vite dev server writes it (`/src/logo.svg`, or `/@fs/<path>` outside the project root), a `.css` or `.scss` import is an empty module, and a `*.module.css` import is an object that answers each name with itself. `?raw` imports the file's text and `?url` its URL. A `mock()` of the file still wins, so does a transform the project configures for it, and a dependency's own asset or stylesheet import works too. Projects on the Jest or Vitest dialect are unchanged.
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
  - @provino/types@0.1.0-rc.11
  - @provino/policy@0.1.0-rc.11
  - @provino/transform@0.1.0-rc.11
  - @provino/resolver@0.1.0-rc.11

## 0.1.0-rc.10

### Patch Changes

- 4a3ad73: A dependency that Node loads itself (an ES module in `node_modules`) can import a subpath of a package with no `exports` map without its extension, as `import { NextResponse } from 'next/server'` does: the worker resolves it as `require` would. Before, the test file failed to load with "Cannot find module … Did you mean to import …?".
- b4b4581: A native ES module that names `module` (an entry point bundled to CommonJS that checks `require.main === module`) no longer throws `ReferenceError: module is not defined`: it gets a `module` object of its own, so the check is false when the file is imported.
- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
  - @provino/policy@0.1.0-rc.10
  - @provino/transform@0.1.0-rc.10
  - @provino/types@0.1.0-rc.10
  - @provino/resolver@0.1.0-rc.10

## 0.1.0-rc.9

### Patch Changes

- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
  - @provino/types@0.1.0-rc.9
  - @provino/policy@0.1.0-rc.9
  - @provino/resolver@0.1.0-rc.9
  - @provino/transform@0.1.0-rc.9

## 0.1.0-rc.8

### Patch Changes

- Updated dependencies [4534450]
  - @provino/types@0.1.0-rc.8
  - @provino/policy@0.1.0-rc.8
  - @provino/resolver@0.1.0-rc.8
  - @provino/transform@0.1.0-rc.8

## 0.1.0-rc.7

### Patch Changes

- d0821a2: An `import()` with a query string (`./x.ts?v`) reads the file without it, each URL its own module; `import()` of a `data:` URL, or of a scheme a `module.registerHooks` hook serves, loads as Node loads it.
- 6002b7a: A syntax error in a module the loader runs is a `SyntaxError`, as Node gives it, with the parser's message and position, and the transform's error as its `cause`. `TransformError.parse` says when a transform failure is the parser's report of a syntax error.
- ce31acb: Error and help messages no longer name internal task ids. A non-empty `plugins` or `alsoServe` says `config key "plugins" isn't supported yet`; `provino --help` no longer says that a build loads the Jest dialect's code or points at the task that builds a refused flag; and the "not implemented yet", "not supported yet" and "not applied" texts of `provino run`, `provino jest` and `provino vitest`, the loader, the environments, core, the orchestrator, coverage, the transform and the inline snapshot matchers drop their task and decision references.
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [021f020]
- Updated dependencies [6002b7a]
- Updated dependencies [26b1b86]
- Updated dependencies [ce31acb]
- Updated dependencies [ba5e5f7]
- Updated dependencies [5713e8e]
- Updated dependencies [30b872f]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
  - @provino/types@0.1.0-rc.7
  - @provino/policy@0.1.0-rc.7
  - @provino/transform@0.1.0-rc.7
  - @provino/resolver@0.1.0-rc.7

## 0.1.0-rc.6

### Patch Changes

- 984aef2: A test run with a warm cache now evaluates per file only what a cold run does, so warm runs are faster and match cold ones. A dependency that a package evaluated per file shares with a shared package (`react` under a component library, beside a testing library that reads `document` as it loads) is evaluated once per worker again, instead of in every test file.
- @provino/policy@0.1.0-rc.6
  - @provino/resolver@0.1.0-rc.6
  - @provino/transform@0.1.0-rc.6
  - @provino/types@0.1.0-rc.6

## 0.1.0-rc.5

### Patch Changes

- @provino/policy@0.1.0-rc.5
  - @provino/resolver@0.1.0-rc.5
  - @provino/transform@0.1.0-rc.5
  - @provino/types@0.1.0-rc.5

## 0.1.0-rc.4

### Patch Changes

- ed9eb4e: The first test file to load a package with a `browser` build (Emotion under jsdom, through MUI) now gets the environment's build from that first load, as later files and Jest do, rather than Node's build alongside it.
- @provino/policy@0.1.0-rc.4
  - @provino/resolver@0.1.0-rc.4
  - @provino/transform@0.1.0-rc.4
  - @provino/types@0.1.0-rc.4

## 0.1.0-rc.3

### Patch Changes

- 49bb02a: A cold cache no longer leaves a worker with some packages shared that a warm run evaluates per file: everything a package learned as per-file imports is evaluated per file too, whatever else loaded it first, so a test that passes on a warm cache no longer hangs on a cold one.
- @provino/policy@0.1.0-rc.3
  - @provino/resolver@0.1.0-rc.3
  - @provino/transform@0.1.0-rc.3
  - @provino/types@0.1.0-rc.3

## 0.1.0-rc.2

### Patch Changes

- Updated dependencies [d015c8e]
  - @provino/types@0.1.0-rc.2
  - @provino/policy@0.1.0-rc.2
  - @provino/resolver@0.1.0-rc.2
  - @provino/transform@0.1.0-rc.2

## 0.1.0-rc.1

### Patch Changes

- @provino/policy@0.1.0-rc.1
  - @provino/resolver@0.1.0-rc.1
  - @provino/transform@0.1.0-rc.1
  - @provino/types@0.1.0-rc.1

## 0.1.0-rc.0

### Patch Changes

- e33f3ad: A CommonJS test or module can call `import()`: it loads through the file's own module registry, where it used to throw `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`. `import.meta` has no prototype, as Node's, and `import.meta.resolve` answers a relative, absolute or `file:` specifier it can't find with the URL it names, as Node does (a missing package still throws). The loader's semantics are now checked against native Node, case by case (live bindings, cycles, top-level await, `import.meta`, `import()`, `require(esm)`, `__esModule` under both interops, JSON, a shared `.node` addon, `require.cache`, re-evaluation after a failure); the differences that remain are listed as divergences. The test runtime costs less per test (about 7 µs to 5 µs for an empty test with three hooks): the test context's keys are plain properties, as Vitest's are, so they are now writable.
- dbb0604: A failure's stack frames point at the line and column of the test file as written, as Jest's do. They used to point into the code Provino ran (the transform's output with its imports moved and rewritten, or a Jest transformer's such as `@swc/jest`), so a frame below a file's imports could be many lines off. The worker now maps every frame in a module the loader compiled through that module's source map, the first line included, and so do `--detectOpenHandles`' creating stacks and their code frames.
- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
- Updated dependencies [a9571da]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [ddb10bf]
- Updated dependencies [646c3e3]
- Updated dependencies [646c3e3]
- Updated dependencies [475232b]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [14850e9]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [a602762]
- Updated dependencies [dd8b08f]
- Updated dependencies [cffb867]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d464f91]
- Updated dependencies [133727f]
- Updated dependencies [a56ca80]
- Updated dependencies [3872fb2]
- Updated dependencies [6186141]
- Updated dependencies [fe9ad4f]
- Updated dependencies [a2764b2]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [26ed357]
- Updated dependencies [4f255d8]
- Updated dependencies [a21fdff]
  - @provino/types@0.1.0-rc.0
  - @provino/transform@0.1.0-rc.0
  - @provino/policy@0.1.0-rc.0
  - @provino/resolver@0.1.0-rc.0
