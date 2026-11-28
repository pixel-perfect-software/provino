---
"provino": patch
"@provino/dialect-vitest": patch
"@provino/transform": patch
"@provino/loader": patch
"@provino/types": patch
"@provino/config": patch
"@provino/orchestrator": patch
---

`provino vitest` runs a project's Vite plugins. A config with `plugins` is read through the project's own `vitest/node` (every plugin's `config` and `configResolved` hook runs), and each worker reads the config again and runs the plugins' `buildStart`, `resolveId`, `load` and `transform` hooks (with their `filter`) on the modules an `import` reaches: a virtual or `\0` module a plugin resolves and loads works, and a normal plugin sees a TypeScript module after its types are taken out, as after Vite's own step. `@vitejs/plugin-vue`, `@sveltejs/vite-plugin-svelte`, `vite-tsconfig-paths` and `vite-plugin-svgr` work. A `define` key with a JSON value is a global of the worker, as Vitest sets it. `@vitejs/plugin-react` is left out (Oxc compiles JSX); a hook that needs a dev server or the module graph fails with `VITE_HOOK_UNSUPPORTED`, naming the plugin; a `require` never meets the plugins. A plugin's version, its code or the config file changing misses the transform cache. A project without plugins loads none of this.
