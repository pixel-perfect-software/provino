---
"provino": patch
---

Provino starts only as many workers as the run's predicted work needs, up to `maxWorkers`. With history (each file's last time in the results cache and a start cost measured on this machine), a run starts the smallest number of workers that finishes about as soon as `maxWorkers` would; without it, a run starts two and adds one only while the files waiting would take longer than starting another worker costs. `maxWorkers` stays the cap, and the in-band choice is unchanged.
