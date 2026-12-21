---
'provino': patch
'@provino/orchestrator': patch
'@provino/transform': patch
'@provino/loader': patch
---

A project's Jest transformers now load once a run, in a thread of the coordinator that transforms for every worker and reads ahead in the order the files will run, instead of once in every worker. A service that stops makes the workers transform on their own, with one warning line.
