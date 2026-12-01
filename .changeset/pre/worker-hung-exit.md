---
"provino": patch
"@provino/types": patch
---

A worker that answered its stop but whose process then did not exit within the teardown timeout is killed and reported as a warning, no longer as a run error that fails the run. A stop that times out now says how far it got (stop sent, stopped received, link closed, process not exited), in `WorkerExit`'s new `stop` field (`StopProgress`).
