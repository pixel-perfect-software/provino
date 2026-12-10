// knip (T1.6): unused files and dependencies, dependencies a file uses but its package.json
// doesn't list, and imports that don't resolve. `pnpm hygiene` runs it and fails on any of those.
// Unused *exports* and exported *types* are reported as warnings: the tree has a baseline of them
// (mostly vendored upstream code and helpers exported for tests), and clearing it is a cleanup
// of every package, not packaging. `pnpm knip` prints them.
//
// `ignoreDependencies` below holds only what a static read of the imports can't see: packages
// that are loaded by name at run time, run as tools, or bundled into `provino`. Each says why.
import type { KnipConfig } from 'knip'
import { INCLUDE_GLOBS, migratedDirs } from './tooling/packaging/src/dogfood.ts'
import { readManifest } from './tooling/packaging/src/package-json.ts'

/**
 * B23e, T11.11 (D124): the ecosystem packages `@provino/harness` records with and `provino` tests
 * with. A fixture project loads each by name from its own node_modules, as Jest does, so no
 * import of ours names it.
 */
const ECOSYSTEM_PACKAGES: readonly string[] = [
  '@testing-library/dom',
  '@testing-library/jest-dom',
  '@testing-library/react',
  '@testing-library/user-event',
  'identity-obj-proxy',
  'jest-axe',
  'jest-canvas-mock',
  'jest-extended',
  'jest-fetch-mock',
  'jest-image-snapshot',
  'jest-mock-extended',
  // The `ecosystem/custom-snapshot-*` setup files call its matchers from a custom matcher (D128).
  'jest-snapshot',
  'jest-styled-components',
  'jest-when',
  'msw',
  'react',
  'react-dom',
  'styled-components',
]

const config: KnipConfig = {
  rules: {
    exports: 'warn',
    types: 'warn',
    nsExports: 'warn',
    nsTypes: 'warn',
    duplicates: 'warn',
    enumMembers: 'off',
  },
  ignore: [
    // Fixtures the recorder or the corpus runs as projects: they import packages the recorder
    // installs at run time and modules that are meant to be missing.
    '**/fixtures/**',
    'packages/harness/sample/**',
    // Vendored upstream code (rules/vendored-upstream.md): kept as upstream wrote it.
    '**/vendor/**',
  ],
  workspaces: {
    '.': {
      // `pnpm test:provino` runs it by path.
      entry: ['tooling/provino/all.config.ts'],
      ignoreDependencies: [
        // Run as tools by `tooling/packaging` (`node <bin>`) and by root scripts.
        '@arethetypeswrong/cli',
        '@microsoft/api-extractor',
        // The TypeScript 6 API that dependency-cruiser and API Extractor load under `typescript`.
        '@typescript/typescript6',
        'dependency-cruiser',
      ],
    },
    'tooling/packaging': {
      // CI runs it by path (`.github/actions/scope`'s `lockfile-importers`).
      entry: ['src/lockfile-scope-cli.ts'],
    },
    'tooling/boundaries': {
      // Declared by the package map (its manifest node lists them); not imported by a source file.
      ignoreDependencies: ['@provino/types'],
    },
    'packages/bench': {
      // The children `native-path.ts` spawns by path (`join(dir, …)`), which knip can't follow.
      entry: ['src/loader/native-path-node.ts', 'src/loader/native-path-provino.ts'],
      // The runners and libraries the generated benchmark suites and the baselines install or import.
      ignoreDependencies: [
        '@swc/core',
        '@swc/jest',
        '@testing-library/dom',
        'date-fns',
        'es-module-lexer',
        'jest',
        'jest-environment-jsdom',
        'lodash',
        'magic-string',
        'pretty-format',
        'vitest',
        'zod',
      ],
      // A system tool, not a package: `provino-bench instructions` runs it on Linux (T12.13).
      ignoreBinaries: ['valgrind'],
    },
    'packages/dialect-vitest': {
      // `env.test.ts` finds Vite through Vitest's own install, to hold `loadEnv` to the real one.
      ignoreDependencies: ['vite'],
    },
    'packages/harness': {
      // Subjects the recorder runs (real Jest and Vitest), and Babel plugins its Jest config names.
      ignoreDependencies: [
        '@babel/plugin-transform-modules-commonjs',
        '@babel/preset-react',
        '@babel/preset-typescript',
        'babel-plugin-jest-hoist',
        // The TSX inline snapshot fixture's Babel config names it (B23d B1).
        '@babel/preset-typescript',
        'jest',
        'jest-environment-node',
        'jest-html-reporters',
        'jest-junit',
        'jest-serializer-vue',
        'jest-silent-reporter',
        'jest-sonar-reporter',
        // The watch plugins `watch/plugin-typeahead-*` name in their Jest config (B23c, D120).
        'jest-watch-typeahead',
        // The runner the `cli/light-runner-*` fixtures name in their Jest config.
        'jest-light-runner',
        // B23e, T11.11 (D124): the ecosystem packages a fixture project loads from its own node_modules.
        ...ECOSYSTEM_PACKAGES,
        // The Prettier 3 Jest finds from the recorder's work directory (`snapshot/inline-prettier`).
        'prettier',
        // The transformer `cli/transform-swc-factory-scope`'s preset names, and its native core.
        '@swc/core',
        '@swc/jest',
      ],
      // A system tool, not a package: the corpus installs ask `mise which corepack` for the corepack mise.toml pins.
      ignoreBinaries: ['mise'],
    },
    'packages/transform': {
      // Babel plugins and presets the hoist corpus and T3.8's fixture name as strings.
      ignoreDependencies: [
        '@babel/plugin-transform-modules-commonjs',
        '@babel/preset-typescript',
        // The Vite plugin fixtures' configs import them (`fixtures/vite/*/vite.config.mjs`).
        '@sveltejs/vite-plugin-svelte',
        '@vitejs/plugin-vue',
        'svelte',
        'vite-plugin-svgr',
        'vite-tsconfig-paths',
        'vue',
        // The module host's render test imports them by a variable name (the workspace has no React types).
        'react',
        'react-dom',
      ],
    },
    'packages/dialect-jest': {
      // Environment packages the adapter tests load by name (T8.5).
      ignoreDependencies: [
        'jest-environment-jsdom-29',
        'jest-fixed-jsdom',
        'jest-environment-node',
        '@edge-runtime/jest-environment',
        // The inline snapshot writer resolves Babel by name, from the project first (D122).
        '@babel/core',
        '@babel/generator',
        '@babel/plugin-syntax-jsx',
        '@babel/plugin-syntax-typescript',
        'babel-preset-current-node-syntax',
      ],
    },
    'packages/snapshot': {
      // The oracle for the vendored key order (T7.9), required by a test through `createRequire`.
      ignoreDependencies: ['natural-compare'],
    },
    'packages/lazy': {
      // The type-check tests run its `bin/tsc` found by path (`test/support/tsc.ts`), which knip can't see.
      ignoreDependencies: ['typescript-5.9'],
    },
    'packages/core': { ignoreDependencies: ['@types/sinonjs__fake-timers'] },
    'packages/timers': { ignoreDependencies: ['@types/sinonjs__fake-timers'] },
    'packages/coverage': {
      // The oracles of T8.10 (`instrument.test.ts`, `initial-coverage.test.ts`): Jest 30.5.2's own
      // Istanbul instrumenter and Babel, loaded by name through `createRequire`.
      ignoreDependencies: ['@babel/core', 'babel-plugin-istanbul', 'istanbul-lib-instrument'],
    },
    'packages/env-shared': {
      // Declared by the package map; not imported yet.
      ignoreDependencies: ['@provino/types'],
    },
    'packages/orchestrator': {
      // Named in a doc comment (the `@jest-environment jsdom` pragma), which knip reads as an import.
      ignoreDependencies: ['jest-environment-jsdom'],
    },
    'packages/provino': {
      // Its test files are a migrated package's (the loop below adds them); these two are
      // preloads the built-bin tests read as text and pass as `data:` URLs (`childEnv` in
      // `test/support.ts`), so no import names them.
      entry: ['test/block-oxc-bindings.ts', 'test/load-recorder.ts'],
      ignoreDependencies: [
        // Every dependency of `provino`: the packages it inlines import them and the build leaves
        // them external, so no file of its own does, and after a build knip also reads its
        // declarations (dist/*.d.ts), which import some of them, but not others. The list is the
        // manifest's, so it can't drift: `pnpm hygiene` (umbrella-deps) proves each is needed by
        // an inlined package, and tsdown's `onlyImport` fails a build that imports one it lacks.
        // One pattern, not one entry per name: which of them dist/*.d.ts imports depends on
        // whether a build has run, and knip would hint at the others as needless on one side.
        new RegExp(
          `^(?:${Object.keys(readManifest('packages/provino').dependencies)
            .map((name) => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
            .join('|')})$`,
        ),
        // A test symlinks a real jest-environment-jsdom into a project.
        'jest-environment-jsdom',
        // `built-types.test.ts` runs its `bin/tsc` found by path (`compilerBin`), which knip can't see.
        'typescript-5.9',
        // Inlined by the build only (`WORKER_ENTRIES`' `worker/vitest-runtime`, B25b): no source of
        // `provino`'s imports it until `provino vitest` exists (T11.16, Phase 7).
        '@provino/dialect-vitest',
        // The third-party reporters `reporters-third-party.test.ts` names in a Jest config.
        'jest-html-reporters',
        'jest-junit',
        'jest-silent-reporter',
        'jest-sonar-reporter',
        // The watch plugins `jest-watch-plugins.test.ts` links into its projects (B23c, D120).
        'jest-watch-typeahead',
        // The runner the `cli/light-runner-*` fixtures name in their Jest config, which
        // `jest-light-runner.test.ts` runs against `provino jest`.
        'jest-light-runner',
        // B23e, T11.11 (D124): the ecosystem packages the tests' projects load from this package's node_modules.
        ...ECOSYSTEM_PACKAGES,
        // What the inline snapshot tests' projects resolve: Prettier 3, and babel-jest with the
        // presets the TSX fixture's Babel config names (B23d B1).
        'prettier',
        'babel-jest',
        '@babel/preset-react',
        '@babel/preset-typescript',
      ],
    },
  },
}

// B27g2: a migrated package's `test` script no longer names its test files (the runner finds them),
// so knip is told where they are, from the same facts the shared config and `test-shards check` read.
// They are added to the entries a workspace above names itself (`packages/provino`'s preloads),
// never in place of them.
for (const dir of migratedDirs(import.meta.dirname)) {
  const own = config.workspaces?.[dir] ?? {}
  const named = own.entry === undefined ? [] : [own.entry].flat()
  config.workspaces = {
    ...config.workspaces,
    [dir]: {
      ...own,
      entry: [...named, ...INCLUDE_GLOBS, 'provino.config.ts', 'test/**/*.test-d.ts'],
    },
  }
}

export default config
