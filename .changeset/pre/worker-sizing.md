---
"provino": patch
---

Provino starts the fewest workers its history predicts will finish about as soon as `maxWorkers` would, up to `maxWorkers`, and grows when files run longer. Without history a run starts two workers and adds more while the files waiting, or the files running, would take longer than starting another worker costs. `maxWorkers` stays the cap, and the in-band choice is unchanged.
