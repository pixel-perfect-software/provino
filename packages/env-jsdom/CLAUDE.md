# @provino/env-jsdom

Provino's own jsdom environment (Track 8, T8.3's jsdom part; B17c part 3). Runs in the worker (layer 3); imports `@provino/types` and `@provino/env-shared`, and names no dialect. It serves `provino.config` and neutral projects, and is what a Vitest-dialect project with `environment: 'jsdom'` gets. **A Jest project read by `provino jest` does not reach it:** D44 sends its `jsdom` through the Jest adapter to the project's own `jest-environment-jsdom` (`provino`'s `JEST_BUILT_INS` lists only `node`).

`jsdom` is a **peer dependency** (`>=26 <32`, Track 8; jsdom 31 declares `engines.node` `^22.22.2 || ^24.15.0 || >=26.0.0`, so a project on Node 22.15 to 22.22.1 or 24.0 to 24.14 can't use it, which is jsdom's own requirement) and a pinned devDependency (the catalog). `prepare` imports it once per worker; a missing package is `ENV_JSDOM_NOT_INSTALLED`.

## Map

| Path | Role |
|---|---|
| `src/environment.ts` | `jsdomEnvironment` (`Environment<'jsdom', JsdomSetupOptions>`, realm `worker`: `JsdomEnvironmentOptions`, JSON as a config gives it, with a `jsdom` bag that may hold a live value a dialect's adapter hands it in the worker, such as a `CookieJar`): `prepare`, `setup`, the error-event bridge |
| `src/stand-ins.ts` | `installStandIns(window)`: the browser APIs jsdom lacks, when the `standIns` option is on |
| `src/errors.ts` | `JsdomEnvironmentError`: `ENV_JSDOM_NOT_INSTALLED`, `ENV_JSDOM_NOT_PREPARED`, `ENV_JSDOM_REALM_UNSUPPORTED` |

## What `setup` does

1. Builds a `JSDOM` from the options: `html` (default `<!DOCTYPE html>`), `url` (default `http://localhost:3000`), `pretendToBeVisual` (default `true`, so `requestAnimationFrame` exists), `runScripts: 'dangerously'` (Jest's and Vitest's default), `userAgent` (see below), then the `jsdom` bag (any other constructor option) last. Its virtual console forwards to the file's `console`.
2. Bridges errors: an `error` event on the window with no listener of the test's own is prevented and sent to `process.emit('uncaughtException', error)`, where the runtime charges it (Jest's and Vitest's behaviour). `window.addEventListener`/`removeEventListener` count the test's `error` listeners.
3. Gives the window Node's `Buffer`, the fetch family (`fetch`, `Request`, `Response`, `Headers`, `AbortController`, `AbortSignal`, `URLSearchParams`) and, where it has none, `structuredClone`, `TextEncoder`/`TextDecoder` and the channel classes. `window.jsdom` is the `JSDOM`.
4. Takes a descriptor snapshot of the global (`snapshotProperties`), then `populateGlobal(globalThis, window, { bindFunctions: true })`.
5. With `windowIntrinsics: 'worker'` in the context (`orchestrator.windowIntrinsics`: neutral `worker`, Vitest `window`), `linkWindowRoots(globalThis, window)` (`@provino/env-shared`): a node is an instance of the test's `Object` and a `DOMException` of its `Error`.
5b. In the same case, `linkWindowToJSON(globalThis, window)` (`@provino/env-shared`): each `toJSON` of the window's interfaces answers in the worker's realm (below).
6. With `processObject: 'per-file'` in the context (`orchestrator.processObject`), installs `createFileProcess()` (`@provino/env-shared`) as `globalThis.process`; the snapshot puts the worker's back. The error bridge emits on the worker's own `process` (imported from `node:process`), where the runtime listens, not on the file's copy.

`teardown` removes the error handler and closes the window, and in a `finally` (so a `close()` that throws still restores) runs the snapshot's `restore()`. That alone puts back the populated keys and whatever the test added or changed; `populated.restore()` is not called, since a populated key the test made non-configurable would make it throw before the report. It returns an `EnvironmentTeardownReport` naming any key it could not restore (D22), else nothing.

**`window.close()` cancels only jsdom's own timers.** The global keeps Node's `setImmediate` and `setTimeout` (the window's timers are not populated over them), and `MessageChannel`/`MessagePort` are Node's (`NODE_FILLS`), so work a file queues there outlives the window. The environment does nothing about that: for a native project the worker drains and clears the file's pending immediates and timeouts before it calls `teardown` (`orchestrator.windowFileWork`, `packages/orchestrator/CLAUDE.md` → "A window file's queued work"), and a Vitest-dialect project keeps Vitest's behaviour.

## Stand-ins (`src/stand-ins.ts`, option `standIns`)

Off in this package (default `false`): a Vitest-dialect project with `environment: 'jsdom'` reaches it too, and Vitest's jsdom has none of these (`compat`). `@provino/config`'s `resolveProject` does not name it: `NativeRuntimeRefs.environmentOptions` (`provino`'s `built-ins.ts`: `{ jsdom: { standIns: true } }`) is the default for a project with **no dialect**, by resolved environment name, under the project's own `environmentOptions` (`{ standIns: false }` wins), so a native project gets them (`speed`: no setup file each). It installs, each only where the window lacks it and as a writable, configurable property (so a project's assignment or `defineProperty` replaces it): `window.matchMedia` (never matches, an `EventTarget` of the window behind the listener methods; jsdom has its own from 31.1, which stays), `Element.prototype.scrollIntoView` (no-op), `animate` (a finished `Animation`-shaped object) and `ResizeObserver` (never calls back). `getClientRects` always replaces jsdom's, which answers `[]`: a fresh zero `DOMRect` per call for a connected element whose computed `display`, and every ancestor's (through shadow hosts), is not `none` and whose own is not `contents` (no box; its children keep theirs); else an empty list. The ancestor walk calls `getComputedStyle` per node, so one call costs the element's depth: `display` is not inherited, so no ancestor can be skipped, which is the cost of honouring a stylesheet's `display: none`. The prototypes belong to the window, which `teardown` closes; `matchMedia` and `ResizeObserver` are populated onto the global and put back by the snapshot.

## The user agent across the peer range (`src/window.ts`)

`createDom(jsdomModule, options, console)` builds the window and is what the tests run against jsdom 26.1.0 (`jsdom-26`), 30 (the catalog's `jsdom`) and 31.3.0 (`jsdom-31`), the last two catalog aliases with type shims in `src/jsdom-aliases.d.ts`. A case on 31 runs only when `process.versions.node` satisfies jsdom 31's own `engines.node`, read from its package.json (`src/jsdom-versions.ts`), and is skipped with that reason otherwise: CI's Node 22.15 leg is outside it, which is why the main dev `jsdom` stays 30. A user agent must not turn subresource loading on. Decided by what the installed jsdom exports, not by a version: with `ResourceLoader` (26 to 29) it is a `ResourceLoader` subclass whose `fetch` returns `null`, since a plain `resources` object is refused there; without it (30, where any `resources` value sets `loadSubresources`) `navigator.userAgent` is defined after construction, and XHR keeps jsdom's own header. jsdom 26 to 29 call the console method `sendTo`, 30 and 31 `forwardTo`; both are handled. What 31 changes that a case sees: `document.readyState` is `"interactive"` right after construction where 30 gives `"loading"` (no test here reads it), and the `toJSON` realm below.

## `toJSON()` under jsdom 31 (`linkWindowToJSON`, `windowIntrinsics: 'worker'`)

jsdom 31 builds the result of `toJSON()` in the method's realm, the window's, where 26 to 30 build it in the worker's. So a native test's `new DOMRect(0, 0, 1, 1).toJSON()` or `performance.toJSON()` is no `Object` and fails `toStrictEqual` against a literal, where Jest (the test runs inside the window) passes. Every interface in jsdom's constructor registry with its own `toJSON` is `DOMRectReadOnly` (which `DOMRect` inherits), `Performance` and `URL` (a string result), and from 31.1 `DOMMatrixReadOnly`, `DOMPointReadOnly` and `DOMQuad`; the environment wraps each in place, copying a result whose prototype is the window's `Object.prototype` or `Array.prototype` (nested plain objects and arrays too) into the worker's. The wrapper decides by the result, not the version, so on 26 to 30 it hands back what the method returned. With `windowIntrinsics: 'window'` (the Vitest dialect) nothing is wrapped, as Vitest's tests share the window's realm. `src/window-to-json.test.ts` (26, 30, 31) and `@provino/env-shared`'s `realm-bridge.test.ts`.

## Options

`EnvironmentOptionsMap['jsdom']` in `@provino/types`: `url`, `html`, `userAgent`, `pretendToBeVisual`, `standIns`, `jsdom`, and `customExportConditions`. **`customExportConditions` is not read here:** the coordinator calls the policy's `orchestrator.environmentConditions` with the options, and the neutral behaviour (`@provino/policy`) returns the option when it is a list of strings, else `['browser']` for jsdom. Vitest's dialect has its own, `vitestEnvironmentConditions` (`node`, whatever the environment: recorded, `env/conditions-vitest-jsdom`).

## Not copied from Vitest

- Its `URL`, `Request` and Blob/FormData compat wrappers. A jsdom `Blob` is not accepted as a `fetch` body (Node's `fetch` cannot read it), and the window keeps jsdom's own `URL`.
- `setupVM` (realm `context`, T2.8): `setup` throws `ENV_JSDOM_REALM_UNSUPPORTED`. The neutral `isolationDefault` for jsdom is `registry` (D207); a project that asks for `realm` gets this error.

## Tests

- `src/environment.test.ts`: on the real global, each case synchronous and inside `guarded` (puts the touched keys back whatever `teardown` did): defaults, options, exact restore, a window per file, `window.close()`, the error bridge with and without a listener of the test's own, the Node fetch classes, the error codes.
- `src/stand-ins.test.ts`: each stand-in on and off over jsdom 26, 30 and 31, a project's own value, `getClientRects` for connected, disconnected, `hidden`, `display: none` and `display: contents` elements and a rect per call. `environment.test.ts` holds the global after teardown. `packages/provino/test/native-jsdom-stand-ins.test.ts`: a native project through the source bin, on and off.
- `test/env-jsdom.test-d.ts`: the public types. `packages/provino/test/env-jsdom.test.ts`: the environment through `run()` on forks.
- `pnpm bench:env` (`@provino/bench`) holds T8.3's bar against a raw `JSDOM` loop.
