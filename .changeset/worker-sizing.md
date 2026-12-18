---
"provino": patch
---

Provino starts the fewest workers its history predicts will finish about as soon as `maxWorkers` would, up to `maxWorkers`, and grows when files run longer. Without history a run starts as many workers as it has files, up to `maxWorkers`, as Jest does, and adds none while the files running are not predicted to outlast starting another worker; a watch session's runs start two and add more while the files waiting, or the files running, would take longer than starting another worker costs. `maxWorkers` stays the cap, and the in-band choice is unchanged.
