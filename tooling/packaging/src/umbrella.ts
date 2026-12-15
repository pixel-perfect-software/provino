import { rmSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import type { UserConfig } from 'tsdown/config'
import {
  ADD_ONS,
  augmentationTarget,
  inPackage,
  isInternalEntry,
  type PluginList,
  rewriteResolveCalls,
  sharedRegistries,
} from './internal-entries.ts'
import { readManifest, runtimeDependencyNames } from './package-json.ts'
import {
  chunkFileName,
  DTS_ONLY,
  type EntryOutputs,
  entriesOf,
  entryFiles,
  PRESET,
} from './preset.ts'

/**
 * The modules a worker loads by file URL (DECISIONS D21): the coordinator resolves each with
 * `import.meta.resolve('<package>/<entry>')` and the worker imports the answer. In the umbrella
 * every `@provino/*` package is inlined, so each of these is an entry of the one build, and the
 * resolve becomes a path to that entry's file (`workerRefs`). Every worker-side module then comes
 * from one chunk graph, with one copy of the engine, instead of a second copy per package.
 * @internal
 */
export const WORKER_ENTRIES: Readonly<Record<string, string>> = {
  '@provino/orchestrator/worker/bootstrap': 'worker/bootstrap',
  '@provino/orchestrator/worker/main': 'worker/main',
  // The transform service's thread (D305): started by the coordinator, once per transform setup,
  // only for a project with transform rules; no worker and no native run loads it.
  '@provino/orchestrator/transform-service': 'worker/transform-service',
  '@provino/expect/table': 'worker/expect-table',
  // The dialects' own worker modules (`/runtime`, `/global-setup`, `/inline-snapshots`,
  // `/affected`) are not here since B27f (D187): each add-on ships them, and its refs name its
  // own files. Vite's alias rule as a mapper, loaded by the worker's loader when a Vitest project has aliases.
  '@provino/resolver/vite-alias': 'worker/vite-alias',
  // The Vite plugin host (B25d, T3.9), created by a worker whose project has plugins: no run
  // without them imports it, and it never imports Vite (the project's plugins do).
  '@provino/transform/vite': 'worker/vite-host',
  '@provino/policy/behaviours': 'worker/policy-behaviours',
  '@provino/env-node': 'worker/env-node',
  '@provino/env-jsdom': 'worker/env-jsdom',
  // happy-dom's environment, loaded only by a project whose `environment` is `happy-dom` (D232).
  '@provino/env-happy-dom': 'worker/env-happy-dom',
  // The native runtime (B27b, D186): the served `provino` module and its globals, for a project
  // with no dialect.
  '@provino/api': 'worker/api',
  // The native snapshot printer's vendored pretty-format (B28): its shim rides `worker/expect-table`
  // (`@provino/expect/table` re-exports it) and `require`s this file on the first snapshot, so a run
  // without one never reads it.
  '@provino/snapshot/printer-impl': 'worker/snapshot-printer-impl',
  // The native inline snapshot writer (B28): the coordinator loads it by ref the first time a run
  // has an inline snapshot to write, and it imports Oxc's parser only then.
  '@provino/snapshot/inline': 'worker/snapshot-inline',
}

/**
 * The entries `table` names (specifier to entry name), each with the source the `provino-source`
 * condition of that subpath gives in its package: a subpath that moved fails here, by name.
 */
function sourcesOf(dir: string, table: Readonly<Record<string, string>>): Record<string, string> {
  const entries: Record<string, string> = {}
  for (const [specifier, name] of Object.entries(table)) {
    const [, pkg = '', rest] = /^@provino\/([^/]+)(?:\/(.+))?$/.exec(specifier) ?? []
    const subpath = rest === undefined ? '.' : `./${rest}`
    const source = entriesOf(readManifest(join(dir, '..', pkg))).find(
      (entry) => entry.subpath === subpath,
    )?.source
    if (source === undefined) {
      throw new Error(`${specifier}: ${pkg} has no "${subpath}" export with a provino-source file`)
    }
    entries[name] = posix.join('..', pkg, source)
  }
  return entries
}

/** Every `@provino/*` import is bundled from source: what the declarations build inlines. */
const PROVINO_SCOPE: RegExp[] = [/^@provino\//]

/** An add-on (D187) or one of its subpaths: an external import, reached by a dynamic import only. */
function isAddOnImport(id: string): boolean {
  return ADD_ONS.some((name) => inPackage(id, name))
}

/** What the JavaScript build inlines: every `@provino/*` package but the add-ons. */
function isEngine(id: string): boolean {
  return PROVINO_SCOPE.some((scope) => scope.test(id)) && !isAddOnImport(id)
}

/**
 * The files the bin answers `--version` and `--help` from before it imports the rest (`usage` lists
 * the reporters, which `reporter-names` holds), and `native-binding`, which says what to do when
 * Oxc's binding is missing: kept out of both chunk groups, so `dist/cli.js` and its own small
 * chunks import nothing that loads an Oxc package.
 */
const BIN_LIGHT_FILES = [
  'usage',
  'reporter-names',
  'version',
  'native-binding',
  'quick',
  'compile-cache',
  'node-loader',
]

/**
 * The umbrella's entries, name to source: the subpaths of `provino`'s own `exports`, its bin
 * (`bin` is the source, `publishConfig.bin` names the file in `dist/`), and each worker module,
 * whose source is the `provino-source` of that subpath in its package.
 * @internal
 */
export function umbrellaEntries(dir: string): Readonly<Record<string, string>> {
  const manifest = readManifest(dir)
  const entries: Record<string, string> = {}
  for (const entry of entriesOf(manifest)) entries[entry.name] = entry.source
  for (const [bin, built] of Object.entries(manifest.publishBin)) {
    const name = /^\.\/dist\/(.+)\.js$/.exec(built)?.[1]
    const source = manifest.bin[bin]?.replace(/^\.\//, '')
    if (name === undefined || source === undefined) {
      throw new Error(
        `${manifest.name}: bin "${bin}" needs a "bin" source and a publishConfig.bin of the form ./dist/<name>.js`,
      )
    }
    entries[name] = source
  }
  return { ...entries, ...sourcesOf(dir, WORKER_ENTRIES) }
}

const MARK = '__provino_ref__:'

/**
 * The coordinator's source files: nothing a worker imports. `provino`'s own files are the bin's
 * and `run()`'s; the dialect's policy values (the files that build `jestDialect`) are read by the
 * coordinator, and its `runtime` by the worker.
 */
const COORDINATOR = new RegExp(
  [
    'orchestrator[\\/]src[\\/](?!worker[\\/])',
    // The live terminal output, the HTML report and the blob reports are chunks of their own
    // (`LIVE`, `HTML`, `BLOB`), loaded only when they are chosen.
    'reporters[\\/]src[\\/](?!live[\\/]|html[\\/]|blob[\\/])',
    'config[\\/]src[\\/]',
    'snapshot[\\/]src[\\/]node[\\/]',
    // provino's own files, but not the bin's light ones, nor the engine entries an add-on imports
    // (`internal/engine/`: a worker reads `internal/runtime`, so it must not import this chunk).
    `provino[\\/]src[\\/](?!internal[\\/](?:(?:${BIN_LIGHT_FILES.join('|')})\\.ts|engine[\\/]))`,
  ]
    .map((alternative) => `[\\/]packages[\\/]${alternative}`)
    .join('|'),
)

/** `BIN_LIGHT_FILES`, as a test of a module id. */
const BIN_LIGHT = new RegExp(
  [
    `[\\\\/]packages[\\\\/]provino[\\\\/]src[\\\\/]internal[\\\\/](?:${BIN_LIGHT_FILES.join('|')})\\.ts$`,
    // The compile cache the bin turns on first (T3.7): a leaf that imports only `node:` modules, and
    // the one file of the transform it shares (the `CACHEDIR.TAG` writer). The V8 code cache's
    // `cache.ts` and `pack.ts`, which only the loader uses, are `LOADING`'s (B27e): as a chunk of
    // their own they were one more file in every worker's cold start.
    `[\\\\/]packages[\\\\/]transform[\\\\/]src[\\\\/](?:v8cache[\\\\/](?:index|mode|native)\\.ts$|cache[\\\\/]store\\.ts$)`,
  ].join('|'),
)

/**
 * The two leaves of the compile cache that the loading stack shares with the bin: the cache mode
 * and the transform cache's store (with the `CACHEDIR.TAG` writer). Left to Rolldown, they share
 * a chunk only while every entry that reaches one reaches the other: a dynamic import of
 * `@provino/transform` from another graph (`@provino/config`'s Oxc fallback) split `store.ts`
 * into a chunk of its own, one more file in every worker's cold start. Named for the chunk they
 * always made.
 */
const COMPILE_CACHE_LEAVES =
  /[\\/]packages[\\/]transform[\\/]src[\\/](?:v8cache[\\/]mode\.ts|cache[\\/]store\.ts)$/

/**
 * The loading stack: the transform, the resolver and the loader. Their third-party packages are
 * Oxc's natives (`oxc-parser`, `oxc-transform`, `oxc-resolver`), `oxc-walker`, `magic-string` and
 * `@jridgewell/*`, about 17 ms of cold import that a worker pays when it runs a file and
 * `import { expect } from 'provino'` does not. Kept in a chunk of their own, the `expect` runtime's
 * graph (`worker/jest-runtime.js` and the `shared` chunk it imports) loads none of them.
 */
const LOADING = /[\\/]packages[\\/](?:transform|resolver|loader)[\\/]src[\\/]/

/**
 * The Vite plugin host (`@provino/transform/vite`, T3.9, B25g): a worker makes it only when its
 * project has plugins (`loader.moduleHost`), so it is a chunk of its own that only that worker's
 * loader reaches, by ref. Inside `loading.js` every worker would read it.
 */
const TRANSFORM_VITE = /[\\/]packages[\\/]transform[\\/]src[\\/]vite[\\/]/

/**
 * The coverage package (B23b): the Istanbul instrumenter, the collectors and the filter, with the
 * parser and the code writer they import. A worker loads it only when its project asks for
 * coverage, so it is a chunk no other code reaches without a dynamic import.
 */
const COVERAGE = /[\\/]packages[\\/]coverage[\\/]src[\\/]/

/**
 * `provino vitest`'s own file (`vitest-command.ts`, B25g): it imports the Vitest dialect's `/node`,
 * which is the add-on's (D187) and external here, so it is a chunk only `cli.ts`'s dynamic import
 * reaches: in `coordinator.js` every command would need `@provino/dialect-vitest` installed.
 */
const VITEST_NODE = /[\\/]packages[\\/]provino[\\/]src[\\/]internal[\\/]vitest-command\.ts$/

/**
 * `provino jest`'s own files (B27e): `jest-command.ts` and the files only it imports. They import
 * the Jest dialect's `/node`, which is the add-on's since B27f (D187) and stays an external import,
 * so they are a chunk that only `cli.ts`'s dynamic import reaches: `provino run` on a native
 * project loads none of it (`packages/provino/test/native-load.test.ts`), and a missing add-on is
 * found at that import (the install line). The chunk imports `coordinator.js` and `shared.js`,
 * never the other way. Watch's own files stay `WATCH`'s (priority 5, taken first).
 */
const JEST_NODE = new RegExp(
  [
    'provino[\\/]src[\\/]internal[\\/](?:jest-command|jest-reporters|jest-selection|jest-root-hint|provino-flags|select-projects)\\.ts$',
  ]
    .map((alternative) => `[\\\\/]packages[\\\\/]${alternative}`)
    .join('|'),
)

/**
 * Watch mode (B23f): the driver, its interrupt latch, the orchestrator's watch session and file
 * watcher, and Jest's watch loop rebuilt in the dialect. `provino jest` imports its driver
 * and `provino run` its own (`native-watch.ts`, B27k) dynamically under `--watch` and
 * `--watchAll`, so no other run reads them. The plugin error
 * and the terminal constants are the files of the loop the bin names on every run, so they stay out
 * (`plugin-error.ts`, `terminal.ts`).
 */
const WATCH = new RegExp(
  [
    'orchestrator[\\\\/]src[\\\\/]watch[\\\\/](?!.*\\.test\\.ts$)',
    'provino[\\\\/]src[\\\\/]internal[\\\\/](?:jest-watch|native-watch|watch-interrupt|watch-queue)\\.ts$',
  ]
    .map((alternative) => `[\\\\/]packages[\\\\/]${alternative}`)
    .join('|'),
)

/**
 * The coverage reporter and what builds it for `provino run` (B28): both import `@provino/coverage/node`,
 * so they stay a chunk of their own that `provino jest` and `provino run` import dynamically for a run
 * that collects coverage. Shared by two dynamic importers they would otherwise land in `coordinator.js`
 * (`minShareCount: 2`), which would then load the coverage chunk on every run.
 */
const COVERAGE_RUN =
  /[\\/]packages[\\/]provino[\\/]src[\\/]internal[\\/](?:coverage-reporter|native-coverage)\.ts$/

/**
 * The `provino` reporter (B26): `@provino/reporters/live`, the renderer and the live terminal output.
 * `provino` imports it with `await import()` only when the reporter is chosen, so a worker, the
 * `expect` import and a run with another reporter load none of it. What it shares with the other
 * reporters (`style.ts`, the error serializer) stays in `coordinator.js`, which it imports.
 */
const LIVE = /[\\/]packages[\\/]reporters[\\/]src[\\/]live[\\/](?!.*\.test\.ts$)/

/**
 * The `html` reporter (B26 Phase 5): `@provino/reporters/html`, the report's data, its document and
 * the page's script and styles. `provino` imports it with `await import()` only when `html` is
 * chosen, so a worker, the `expect` import and a run with another reporter load none of it. What it
 * shares with the other reporters (the collector, `formatErrors`, `writeAtomically`) stays in
 * `coordinator.js`, which it imports. The page's script is `renderReport` written out by
 * `Function.prototype.toString()`, so it must close over nothing: the chunk is built without
 * minification, and `packages/provino/test/exports.test.ts` runs the built page's script.
 */
const HTML = /[\\/]packages[\\/]reporters[\\/]src[\\/]html[\\/](?!.*\.test\.ts$)/

/**
 * The blob reports (T9.8): `@provino/reporters/blob`, the `blob` reporter and the merge of its
 * files. `provino` imports it with `await import()` only when `blob` is chosen or
 * `--merge-reports` is given, so another run loads none of it.
 */
const BLOB = /[\\/]packages[\\/]reporters[\\/]src[\\/]blob[\\/](?!.*\.test\.ts$)/

/**
 * `@provino/lazy`'s forwarders (`api.ts`) and the three leaves they import, and `@provino/api`'s
 * `ProvinoApiError` (`errors.ts`, which imports nothing): `import 'provino'` and the native runtime
 * (`worker/api`, which serves them) both use them, so both get one class, and `index.js` must not
 * reach `shared.js` for them.
 */
const LAZY_API =
  /[\\/]packages[\\/](?:lazy[\\/]src[\\/](?:api|errors|slot|runtime[\\/]site)|api[\\/]src[\\/]errors)\.ts$/

/** A source file of a workspace package. */
const SHARED = /[\\/]packages[\\/][^\\/]+[\\/]src[\\/]/

/**
 * Rewrites `import.meta.resolve('@provino/…')` of a worker module into a URL of that module's
 * file in this build. Two steps: `transform` marks the call (which chunk it lands in isn't known
 * yet), `renderChunk` writes the path relative to that chunk. A `@provino/…` specifier this table
 * doesn't know fails the build: it would resolve to a package the umbrella doesn't install.
 * @internal
 */
export function workerRefs(): PluginList {
  return [
    {
      name: 'provino-worker-refs',
      transform: {
        filter: { code: 'import.meta.resolve' },
        handler(code, id) {
          const out = rewriteResolveCalls(code, id, (specifier) => {
            if (!specifier.startsWith('@provino/')) return undefined
            const entry = WORKER_ENTRIES[specifier]
            if (entry === undefined) {
              throw new Error(
                `${id}: import.meta.resolve('${specifier}') names a package the umbrella doesn't bundle as an entry (add it to WORKER_ENTRIES; an add-on's file is the add-on's own to name, D187: take the ref from its value, which resolves its files where it is installed)`,
              )
            }
            return `new URL(${JSON.stringify(`${MARK}${entry}.js`)}, import.meta.url).href`
          })
          return out === undefined ? null : { code: out, map: null }
        },
      },
      renderChunk(code, chunk) {
        if (!code.includes(MARK)) return null
        const from = dirname(chunk.fileName)
        const out = code.replace(new RegExp(`${MARK}([^"]+)`, 'g'), (_match, file: string) => {
          const relative = posix.relative(from, file)
          return relative.startsWith('.') ? relative : `./${relative}`
        })
        return { code: out, map: null }
      },
    },
  ]
}

/** What the JavaScript build and the declaration passes write for each of their entries. */
const JS_ONLY: EntryOutputs = { js: true, declarations: false }
const DECLARATIONS_ONLY: EntryOutputs = { js: false, declarations: true }

/** Both builds resolve the `@provino/*` packages to their sources (the `provino-source` condition). */
const SOURCE_RESOLVE = { conditionNames: ['provino-source', 'import', 'node', 'default'] }

/**
 * The tsdown configs of the `provino` package, built in its directory: the JavaScript, the public
 * declarations and the internal declarations. Every `@provino/*` package is inlined (from source,
 * through `provino-source`), the third-party packages the umbrella declares stay external, and
 * nothing else may be imported by the output. The JavaScript and the declarations are separate
 * builds because the chunk groups of the first would name the declarations' own intermediate chunks
 * too, and the two kinds of chunk would overwrite each other.
 * `dist` is emptied here, once, so the builds (which run together) never clean each other's files.
 * @internal
 */
export function umbrellaConfig(dir: string): UserConfig[] {
  rmSync(join(dir, 'dist'), { recursive: true, force: true })
  return umbrellaPasses(dir)
}

/**
 * `umbrellaConfig`'s three builds, read from the manifests and touching no file.
 * @internal
 */
export function umbrellaPasses(dir: string): UserConfig[] {
  const manifest = readManifest(dir)
  const entries = umbrellaEntries(dir)
  const publicEntries = Object.fromEntries(
    Object.entries(entries).filter(([name]) => !isInternalEntry(name)),
  )
  const internalEntries = Object.fromEntries(
    Object.entries(entries).filter(([name]) => isInternalEntry(name)),
  )
  const common: UserConfig = {
    ...PRESET,
    cwd: dir,
    clean: false,
    entry: entries,
    inputOptions: { resolve: SOURCE_RESOLVE },
  }
  return [
    {
      ...common,
      dts: false,
      inputOptions: {
        resolve: SOURCE_RESOLVE,
        // Rolldown sets this itself when a chunk group has `includeDependenciesRecursively: false`
        // (several below do) and warns that it did (INVALID_OPTION). Saying so here changes no output.
        preserveEntrySignatures: 'allow-extension',
      },
      deps: {
        alwaysBundle: isEngine,
        neverBundle: (id: string) => isAddOnImport(id),
        // Nothing from node_modules is bundled: the `@provino/*` packages are workspace sources.
        onlyBundle: [],
        // The output imports only what `provino` declares, and the add-ons (D187), which a user
        // installs beside it: a third-party package a bundled `@provino/*` needs and the umbrella
        // doesn't list is caught here, not by a user's install.
        onlyImport: [...runtimeDependencyNames(manifest), ...ADD_ONS],
      },
      outputOptions: {
        // T1.10: three chunks instead of a dozen small ones, so a worker's cold start loads a
        // handful of files from this package: the loading stack (transform, resolver, loader),
        // the coordinator's code, and every other module more than one entry uses (the engine,
        // shared by the coordinator, the worker's entries and the dialect's runtime).
        codeSplitting: {
          groups: [
            // The compile cache's two shared leaves, one chunk whatever graph reaches them.
            {
              name: 'mode',
              test: COMPILE_CACHE_LEAVES,
              priority: 6,
              includeDependenciesRecursively: false,
            },
            // The coordinator's own code (the run, discovery, the pool, reporters, config) in one
            // chunk, so a worker, which loads none of it, doesn't read it or the packages it
            // pulls (tinyglobby, picomatch): about 10 ms of a cold start.
            {
              name: 'coordinator',
              test: COORDINATOR,
              minShareCount: 2,
              priority: 2,
              // Only the coordinator's own files: what they import (rpc, transform, policy) is shared.
              includeDependenciesRecursively: false,
            },
            // The transform, the resolver and the loader, with the Oxc natives they import: a
            // worker loads them when it runs a file, and the `expect` runtime never does. Taken
            // before `shared`, whatever number of entries use them.
            {
              name: 'loading',
              // The compile cache's files are the bin's (`BIN_LIGHT`, the one list of them).
              test: (id: string) => LOADING.test(id) && !BIN_LIGHT.test(id),
              priority: 3,
              includeDependenciesRecursively: false,
            },
            // The Vite plugin host: loaded by ref, by a worker whose project has plugins only.
            {
              name: 'transform-vite',
              test: TRANSFORM_VITE,
              priority: 5,
              includeDependenciesRecursively: false,
            },
            // The `provino` reporter: loaded by a dynamic import when it is chosen only.
            {
              name: 'live',
              test: LIVE,
              priority: 5,
              includeDependenciesRecursively: false,
            },
            // The HTML report: loaded by a dynamic import when `html` is chosen only.
            {
              name: 'html',
              test: HTML,
              priority: 5,
              includeDependenciesRecursively: false,
            },
            // The blob reports: loaded by a dynamic import for `blob` or `--merge-reports` only.
            {
              name: 'blob',
              test: BLOB,
              priority: 5,
              includeDependenciesRecursively: false,
            },
            // Watch mode: loaded by a dynamic import under `--watch`/`--watchAll` only.
            {
              name: 'watch',
              test: WATCH,
              priority: 5,
              includeDependenciesRecursively: false,
            },
            // `provino jest`'s command: reached by `cli.ts`'s dynamic import only.
            {
              name: 'jest-node',
              test: JEST_NODE,
              priority: 4,
              includeDependenciesRecursively: false,
            },
            // `provino vitest`'s command: reached by `cli.ts`'s dynamic import only.
            {
              name: 'vitest-node',
              test: VITEST_NODE,
              priority: 5,
              includeDependenciesRecursively: false,
            },
            // The coverage reporter and the `provino run` wiring that builds it: coverage runs only.
            {
              name: 'coverage-run',
              test: COVERAGE_RUN,
              priority: 5,
              includeDependenciesRecursively: false,
            },
            // Taken first: with coverage off, no worker loads it.
            {
              name: 'coverage',
              test: COVERAGE,
              priority: 4,
              includeDependenciesRecursively: false,
            },
            // What the `lazy` forwarders in `index.js` need (the error, the call-site marker, the
            // runtime slot): three small leaves, the worker entries use them too, so left to
            // `shared` they would make `import 'provino'` load the whole engine chunk.
            {
              name: 'lazy-api',
              test: LAZY_API,
              priority: 4,
              includeDependenciesRecursively: false,
            },
            {
              name: 'shared',
              test: (id: string) => SHARED.test(id) && !BIN_LIGHT.test(id),
              minShareCount: 2,
              priority: 1,
              // A module the test leaves out (the bin's three) stays out, and is not pulled in as a
              // dependency of one the test takes.
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
      plugins: [...workerRefs(), ...entryFiles(Object.keys(entries), JS_ONLY)],
    },
    // The declarations, in two passes: the public entries, then the add-ons' engine
    // (`internal/*`, D187). One pass would share declaration chunks between them, so the internal
    // entries would move and rename the public declarations (and their API reports, D67).
    {
      ...common,
      entry: publicEntries,
      dts: DTS_ONLY,
      deps: { alwaysBundle: PROVINO_SCOPE, dts: { alwaysBundle: PROVINO_SCOPE } },
      // Its shared declaration chunks go under `chunks/`, so none can take an entry's file name
      // (B27i): one named after an `index.ts` module took `index.d.ts`, which `types` names.
      outputOptions: { chunkFileNames: chunkFileName },
      // `jest.d.ts` and `vitest.d.ts` register their dialect on the registry `config.d.ts` exports.
      plugins: [
        ...augmentationTarget(),
        ...entryFiles(Object.keys(publicEntries), DECLARATIONS_ONLY),
      ],
    },
    {
      ...common,
      entry: internalEntries,
      dts: DTS_ONLY,
      deps: { alwaysBundle: PROVINO_SCOPE, dts: { alwaysBundle: PROVINO_SCOPE } },
      // Its shared declaration chunks go under `internal/`, where no public pass writes.
      outputOptions: { chunkFileNames: 'internal/chunks/[name].d.ts' },
      plugins: [
        ...sharedRegistries(),
        ...entryFiles(Object.keys(internalEntries), DECLARATIONS_ONLY),
      ],
    },
  ]
}
