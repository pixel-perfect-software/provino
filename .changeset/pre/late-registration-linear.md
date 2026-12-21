---
"provino": patch
"@provino/dialect-jest": patch
---

A file that adds many tests while it runs (an environment's helpers registering tests from inside another test) no longer slows down with every test it adds. Tests added one after another reach the coordinator as one `tasks-added` event, and placing them costs what was added rather than a copy of the file's whole tree each time. A synthetic file of 1,000 describe blocks that each add 10 tests went from about 59 s to about 2.4 s on one machine.
