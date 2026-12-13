---
"provino": patch
---

A run of several projects at the realm tier (a `provino jest` run of a multi-project Jest config, the default for the Jest dialect on node) now runs on at most `maxWorkers` workers at a time and reuses them across projects, instead of retiring and restarting workers at each project boundary, as Jest's one worker farm does, and the projects' files are queued in one order. A worker boots each project's runtime on its first file of that project, so the projects sharing a worker each keep their own setup files, globals, test environment, `expect.extend` matchers, snapshot serializers and mock cleanup, and a project whose environment fails to load fails only its own files. Projects below the realm tier keep workers of their own, and so does a project collecting V8 coverage; projects of different dialects never share a worker.
