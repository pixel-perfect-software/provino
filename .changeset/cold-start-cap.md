---
'provino': patch
'@provino/orchestrator': patch
---

A run with no history now starts as many workers as it has files, up to the worker cap, leaving a worker for each other worker key that has files waiting, where it started two and grew from there. A watch session's runs keep the start of two. A file whose recorded time may be a worker's first file's, with no warm time, is predicted at that time less the key's cold start, so a run that started the whole cap no longer plans the cap again.
