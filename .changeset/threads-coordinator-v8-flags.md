---
"@provino/orchestrator": patch
"provino": patch
---

A config's `execArgv` no longer stops a threads run when Provino itself was started with a V8 flag (`node --max-old-space-size=4096 …`). A worker thread refuses V8 and process-wide flags in an explicit list, and the list a thread is given starts with the coordinator's own flags; those the thread refuses are now left out of it, with a value written as the next token (`--title provino`), since they already apply to every thread of the process. A V8 flag in the config's own `execArgv` still fails the thread's start.
