# tooling/boundaries

Package boundaries for the whole repo, generated from one manifest. Private; never published.

## Files

- `packages.json`: **the manifest**, and the only file to edit by hand. A subpath entry's package is the nearest node its name is under, so `@provino/dialect-jest/internal/node` belongs to `@provino/dialect-jest` (D234). One node per package or subpath entry: `dir`, `layer`, `runsIn`, `deps`, `slices`, `neutral`, `bannedPackages`, `compositionRoot`. Its `$comment` explains the fields.
- `generated/` and the root `.dependency-cruiser.json`: written by `pnpm boundaries:write`. Never edit them; `pnpm boundaries` fails when they drift from the manifest. Biome skips them (`biome.json` → `files.includes`), and `.gitattributes` marks them `linguist-generated`, so GitHub collapses them in PR diffs.
- `grit/neutral-no-dialect-name.grit`: hand-written. Which packages it covers comes from the manifest's `neutral` flags.
- `grit/no-bare-scheduling-global.grit`: hand-written. Bans a bare `setImmediate`, `clearImmediate` or `MessageChannel` (any reference to the name, so an import under its own name too) in every package's `src/`, tests and test support exempt: a Jest window file's global had none of them for Provino's own code (`@provino/dialect-jest`'s `hideNodeScheduling`, removed with the adapter's worker-realm path by D291, so the rule's first reason is gone; it stays until it is reviewed), so package code imports them from `node:timers` and `node:worker_threads` under another name.
- `src/manifest.ts` (parse, validate, expand), `src/workspace.ts` (workspace vs manifest and repo conventions), `src/generate.ts` (the generated files), `src/cli.ts` (`check` | `write`, `--root <dir>` for another tree: `cli.test.ts` runs it on a two-package repo of its own; the repo's own tree is CI's `pnpm boundaries` step), `src/text.ts` and `src/paths.ts` (shared helpers), `src/test-support.ts` (test helpers: scratch dirs, `runNode`, `linkPackages`; not a test file).

## What `pnpm boundaries` checks

Every check runs, then dependency-cruiser does, so one run reports everything.

- `manifest-*`: the manifest's own rules (layers point down, worker and coordinator never meet, known keys only), its dirs inside the workspace roots, package names and `package.json` deps, generated files current.
- `workspace-*`: each package's `exports` lists `provino-source` first (so no import resolves to `dist/`), each package is in `tsconfig.json` (and its `test/` in `tsconfig.type-tests.json`), a `node --test` script has tests to run, no placed dir is git-ignored, and the TypeScript 6 pin in `packageExtensions` matches the catalog.
- `no-plugin-suppression`: no `biome-ignore` comment silences the boundary lints. The scan skips a listed file or directory that is gone when it is read (`ENOENT`); any other read error fails the scan.
- The workspace roots come from `pnpm-workspace.yaml`; only `<dir>/*` globs are supported.

## Changing things

- **New package:** add its node (check `monorepo-architecture.md` first; the package map is Tyler's call), create the package, then `pnpm boundaries:write`. `pnpm boundaries` reports `manifest-unknown-package` until both exist.
- **New dependency between packages:** add it to `deps` (layers point down; worker and coordinator never meet), then add it to `package.json`. A package.json dep the manifest doesn't allow fails `manifest-deps`.
- **New policy slice:** add it to `slices` (it must match `neutralPolicy`'s keys; a test checks).
- **New rule:** generate it in `src/generate.ts` (or add a check to `src/workspace.ts`), and add a planted case to `src/planted.test.ts` or `src/workspace.test.ts` that fails without it.
- **A fixture's unresolvable import** needs no entry: `not-to-unresolvable` exempts `packages/harness/fixtures/` as a whole (fixtures are data run in a temp tree; D269).
- **Tests of a subpath entry** go in the package's `test/`: the manifest gives that dir its own `<package>/test` node (`withTestNodes`), which may import every entry.

- **A ban list** (`bannedPackages`, T7.12) is a list of package names (`@scope/*` allowed) that a node's non-test files may not import at run time. It becomes `banned-packages-<node>` in the dependency-cruiser config: `to.path` matches `(^|/)node_modules/<name>/`, so it holds for flat and pnpm layouts, and `dependencyTypesNot: ['type-only']` lets `import type` through. A subpath entry must carry its package's list (`manifest-subpath`). A node may name a top-level `bannedPackageSets` entry instead of listing (`"bannedPackages": "native"`, expanded by `parseManifest`; an unknown name throws). `allowedPackages` lists packages a ban pattern covers that the node may still import (the rule's `to.pathNot`), each with its owner in `note`; a subpath entry carries its package's. Today (B27a, D184): the native path's nodes (`monorepo-architecture.md`, rule 8) ban the `native` set (`jest-*`, `@jest/*`, `expect`, `pretty-format`, `chai`, `@vitest/*`, `vite`, `@babel/*`); no node allows an exception today (B27c vendored `@jest/expect-utils` into `@provino/expect`), and `manifest.test.ts` fails if one comes back without its package in the node's dependencies.

## Gotchas

- **Tests keep scratch files in the OS temp dir or a `.work/` dir** (git-ignored, and in `SKIPPED_DIRS`), never in a checked-in folder: the workspace walk lists those while other packages' tests run.
- **`node_modules` is in the cruise graph,** as edge targets only (`doNotFollow`; the `exclude` list leaves it out of `SKIPPED_DIRS`' regex): the ban rule needs to see an import of a package. Everything else in `SKIPPED_DIRS` is still excluded.

- Biome's `--stdin-file-path` mode doesn't report plugin diagnostics, so `planted.test.ts` copies the config into a scratch dir under the OS temp dir and lints real files. Turbo passes `TMPDIR` through so sandboxes that block `/tmp` work. A scratch dir inside a folder with its own root `biome.json` fails with "nested root configuration".
- `planted.test.ts` drops `FORCE_COLOR`: it overrides `NO_COLOR` for dependency-cruiser and would colour the output it matches.
- GritQL regexes match the whole node, and need `(?:…)` groups. A capturing group counts as a variable, and Biome fails with "regex pattern matched 1 variables, but expected 0".
- dependency-cruiser rejects nested quantifiers like `(?:-[a-z]+)?` as unsafe regexes.
- dependency-cruiser 18.7 runs on the TypeScript 6 API through `packageExtensions` in `pnpm-workspace.yaml`.
- `turbo.json` here turns caching off for `test`: the planted tests read root files (`biome.json`, `generated/`, `.dependency-cruiser.json`) and the tools in `node_modules`, none of which are in this package's Turbo inputs.

- **Own tests import `provino` (B27g2, D191).** The manifest's top-level `testOnlyEntry` (`packages/provino/src/index.ts`) is let through by every `boundary-*` rule, and `test-only-entry` keeps it to test files and its own package. It stays after the move to the pinned runner: the root keeps `provino: workspace:*`, so the tests' `import 'provino'` type-checks (and resolves in the cruise) against the checkout's API, while the pinned runner serves its own at run time. The `provino.config.ts` files and `tooling/provino/{base,all.config}.ts` are left out of the cruise (they name the runner, not package code).
