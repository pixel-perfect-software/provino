---
'@provino/loader': patch
'@provino/transform': patch
---

The loader can read a project's Jest transformers' output through a transform service instead of loading them in each worker, and builds the service's project side (the resolver and the prefetch walk).
