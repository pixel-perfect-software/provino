---
"provino": patch
"@provino/dialect-jest": patch
"@provino/dialect-vitest": patch
"@provino/loader": patch
"@provino/orchestrator": patch
"@provino/policy": patch
"@provino/types": patch
---

Under `provino jest`, a project's own stack walk meets none of Provino's frames below its code, as it meets none of Jest's once it drops `node_modules/jest*`: a dev warning that appends the first frame it keeps ("called from …") no longer names a frame of the runner. The worker's `Error.stackTraceLimit` is 100, as Jest's is. Two new `ModulePolicy` keys carry it, `stackRunnerFrames` and `stackTraceLimit`; native and Vitest runs keep every frame and the process's own limit.
