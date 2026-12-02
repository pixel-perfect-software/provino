# @provino/env-happy-dom

Provino's own happy-dom environment (Track 8, T8.3's happy-dom part; D232). Runs in the worker (layer 3); imports `@provino/types` and `@provino/env-shared`, and names no dialect. A native project reaches it with `environment: 'happy-dom'` (opt-in; jsdom stays the default DOM): `provino`'s `built-ins.ts` `ENVIRONMENTS` names it, and `worker/env-happy-dom` is its own entry of the bundle, so a run that doesn't name it loads neither it nor `happy-dom` (`packages/provino/test/native-load.test.ts`). A Jest project read by `provino jest` does not reach it (`JEST_BUILT_INS` lists `node` only), and `provino vitest` uses the dialect's vendored copy of Vitest's setup instead.

`happy-dom` is an optional **peer dependency** (`>=21 <22`: the catalog's 21.0.4 is the only version tested; Track 8 named `>=20 <22`, widened only when a 20 is tested) and a devDependency (the catalog). `prepare` imports it once per worker (`src/internal/load.ts`); a missing happy-dom itself (`ERR_MODULE_NOT_FOUND` naming the package) is `ENV_HAPPY_DOM_NOT_INSTALLED`, any other load error is rethrown. The window class is typed from happy-dom's own declarations (`typeof import('happy-dom').GlobalWindow`), kept off the public signature (`prepare` returns it as an internal type) so the built declarations never name `happy-dom`.

## Map

| Path | Role |
|---|---|
| `src/environment.ts` | `happyDomEnvironment` (`Environment<'happy-dom', HappyDomEnvironmentOptions>`, realm `worker`): `prepare`, `setup`, `teardown` |
| `src/errors.ts` | `HappyDomEnvironmentError`: `ENV_HAPPY_DOM_NOT_INSTALLED`, `ENV_HAPPY_DOM_NOT_PREPARED`, `ENV_HAPPY_DOM_REALM_UNSUPPORTED` |

## What `setup` does

1. Builds a `GlobalWindow` (not `Window`, which is a vm context): `url` (default `http://localhost:3000`), `width`, `height`, the file's `console`, and `settings` with `disableErrorCapturing: true` (an error in the file's code is the runtime's to charge, so there is no error-event bridge as in env-jsdom). `GlobalWindow` reuses the host's built-ins, so `document.createElement('div') instanceof Object` and `new DOMException() instanceof Error` hold with no `linkWindowRoots`, whatever `windowIntrinsics` says.
2. Takes a descriptor snapshot of the global, then `populateGlobal(globalThis, window, { bindFunctions: true, additionalKeys })` (Vitest's extra keys: `Request`, `Response`, `fetch`, `Headers`, `AbortController`, `AbortSignal`, `URL`, `URLSearchParams`, `FormData`, `MessagePort`).
3. With `processObject: 'per-file'`, installs `createFileProcess()`; the snapshot puts the worker's back.

`teardown` awaits `happyDOM.close()` (happy-dom 21's `close()` aborts the pending timers and fetches itself, so no separate `abort()`), and in a `finally` runs the snapshot's `restore()` and returns the `leakReport` (D22), as env-jsdom does. It is async.

**Timers.** `window.close()` cancels only happy-dom's own timers and frames. The global keeps Node's `setTimeout`/`setImmediate` (populate does not copy the window's), so work a file queued there is cleared by the worker before teardown (`orchestrator.windowFileWork`, `packages/orchestrator/CLAUDE.md`), the same as for jsdom.

## No stand-ins

happy-dom 21 has `matchMedia`, `ResizeObserver`, `IntersectionObserver`, `scrollIntoView`, `animate` and `getClientRects` (one empty rect) itself, checked on 21.0.4, so `built-ins.ts`'s native `environmentOptions` give it none (jsdom's `standIns` option does not exist here).

## Options

`EnvironmentOptionsMap['happy-dom']` in `@provino/types`: `url`, `width`, `height`, `settings` (its `disableErrorCapturing` is always overridden to `true`). Export conditions come from the policy's `environmentConditions` (`DOM_ENVIRONMENTS` includes `happy-dom`).

## Not built

`setupVM` (realm `context`, T2.8): `setup` throws `ENV_HAPPY_DOM_REALM_UNSUPPORTED`. No happy-dom version other than 21 is tested.

## Tests

- `src/environment.test.ts`: on the real global, each case inside `guarded`: defaults, options, exact restore, a window per file, timers and frames, `instanceof`, the load errors (`loadHappyDom` with fake importers), the error codes.
- `test/env-happy-dom.test-d.ts`: the public types.
- `packages/provino/test/env-happy-dom.test.ts`: a native project end to end on the source bin in every pool and the built bin on forks (window as global, a fresh window and global per file, a window frame cancelled at teardown). `native-load.test.ts`: nothing of it loads unless named.
