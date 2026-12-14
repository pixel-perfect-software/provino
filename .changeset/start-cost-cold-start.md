---
"provino": patch
"@provino/orchestrator": patch
"@provino/types": patch
---

A warm run no longer keeps adding workers when each worker's first file pays a cold start (a transform that builds a compiler per worker). A worker's start cost is now spawn to ready plus how far its first file ran over the median of the other files of its worker key, held until such a file has ended, so it holds the cold start; before, the first file was measured against its own history, which held the same cold start, and the cost came out as spawn to ready alone. While a run's first samples are held, the recorded start cost is used rather than spawn to ready. The results cache marks the history of a worker's first file (`FileHistory.first`): it still orders the next run but plans no workers, and counts as the median, as a file with no history does.
