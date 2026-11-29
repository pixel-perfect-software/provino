---
"provino": patch
"@provino/dialect-vitest": patch
"@provino/transform": patch
"@provino/loader": patch
"@provino/types": patch
"@provino/config": patch
"@provino/orchestrator": patch
---

`provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks on the modules an `import` reaches, in Vite 8's order (`enforce`, then each hook's `order`) and with Vite's `filter` rules (an `id` glob is joined onto the root, a `code` string matches code that contains it). A virtual or `\0` module a plugin resolves and loads works, `vi.mock` of a virtual module or of a plugin's alias applies, `this.resolve` skips the calling plugin, and a normal plugin sees a TypeScript module (a `.vue` block with `lang.ts` too) after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin, and the dev server's hooks are never called. A `require` of a module a plugin owns or transforms fails with `LOADER_MODULE_HOST_FAILED`, as does a hook that throws, naming the hook, the module and its importer. Without Vite installed the plugins and `define` are not applied, with one warning. A project without plugins loads none of this and pays nothing for it.
