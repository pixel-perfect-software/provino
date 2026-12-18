---
'@provino/transform': patch
'@provino/loader': patch
'@provino/orchestrator': patch
'@provino/types': patch
'provino': patch
---

A forked worker that keeps waiting on the transform service loads a rule's transformer itself and transforms that rule's files locally for the rest of the run.
