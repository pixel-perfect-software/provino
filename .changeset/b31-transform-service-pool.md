---
'provino': patch
'@provino/orchestrator': patch
'@provino/transform': patch
'@provino/loader': patch
---

The transform service starts more threads for a project's transformers, up to a third of the workers, while forked workers' requests queue behind busy ones.
