---
'provino': patch
'@provino/orchestrator': patch
'@provino/transform': patch
'@provino/loader': patch
---

The transform service starts more threads for a project's transformers, up to a third of the workers, while forked workers' transforms queue behind busy ones; each added thread loads the transformers. Each thread holds up to two requests, so it never waits between them.
