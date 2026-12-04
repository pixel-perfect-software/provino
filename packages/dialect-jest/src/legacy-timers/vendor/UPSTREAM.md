# Vendored upstream: Jest's legacy fake timers

- **Repository:** https://github.com/jestjs/jest (MIT, © Meta Platforms, Inc. and affiliates)
- **Tag:** `v30.5.2`, commit `202dd8a14777c270607c2416bd5034c3c0abc984` (DECISIONS S3)
- **Copied:** 2026-12-04, from the clone in `.refs/jest`
- **Compiled as its own `tsc -b` project** with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` off (DECISIONS D17). Biome skips this directory, so upstream formatting stays and a diff against a newer tag stays readable.
- **Runtime dependencies,** pinned to what `@jest/fake-timers@30.5.2` depends on: `jest-message-util` 30.5.1 (the not-faked warning's stack, required on first use). `jest-util`'s `setGlobal` is inlined (patch 2); `jest-mock` is types only (a devDependency); the mock functions are Provino's (`../index.ts` hands the class `@provino/mock`'s `createMockFn` as its `moduleMocker.fn`).

## Files

| File here | Source (`packages/jest-fake-timers/src/`) | How |
|---|---|---|
| `jest-fake-timers/legacyFakeTimers.ts` | `legacyFakeTimers.ts` | copied, patched |

Not copied: `modernFakeTimers.ts` (`@provino/timers` is the modern clock) and `index.ts`. The wiring Jest does around the class is `../index.ts`: the environment's `timerConfig` (`jest-environment-node` 30.5.2 `index.ts` L77-L87, `jest-environment-jsdom-abstract` 30.5.2 `index.ts` L158-L166) and the `jest` members that refuse legacy timers (`jest-runtime` 30.5.2 `internals/JestGlobals.ts` L308-L447).

## Local patches

Every patch is marked `// provino: <reason>` in the file.

1. **`jest-message-util` is required on first use** (`createRequire`), not imported: only the not-faked warning formats a stack, so legacy timers that never warn load none of it. Its type is imported for `StackTraceConfig` and the function's signature.
2. **`jest-util`'s `setGlobal` is inlined** as the `Reflect.set` it is with its default `afterTeardown: 'clean'` (`jest-util` 30.5.1 `setGlobal.ts`), so `jest-util` is not loaded.
3. **`moduleMocker` is typed `Pick<ModuleMocker, 'fn'>`**: the class calls `fn` alone, and Provino's mock engine supplies it.
4. **A `timerAPIs` option**: the timer globals as the environment had them when its clock was made. Jest's environment builds its legacy timers in its constructor, before anything is faked, and the class reads them from `global`; Provino builds them on first use, maybe while the modern clock is installed, so the clock hands over what it saw when it was made. Without the option the class reads `global` as upstream does.
5. **`TimerAPI` is exported** (a type), for that option.
6. **A `Global` type**: `typeof globalThis` with `cancelAnimationFrame` and `requestAnimationFrame`, which Node's global types lack and Jest's build gets from the DOM library; it types `global`, `_global` and the two `TimerAPI` members. Types only.
