---
"@provino/transform": patch
---

Add the building blocks for running a ts-jest project's TypeScript through Provino's own Oxc pipeline: a plan for each recognised ts-jest rule (which tsconfig options change the output, and which rules and files must keep ts-jest), guards for syntax a per-file transform can't reproduce, written-in-house helpers for legacy decorators in place of Oxc's runtime package, and a reader for the `"provino": { "tsJest": "run" }` opt-out key in `package.json`. Nothing is routed through them yet.
