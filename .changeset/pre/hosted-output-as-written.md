---
"provino": patch
---

`provino jest` runs a project transformer's output as written, as Jest does: no `jest.mock` call is moved after a transformer that doesn't hoist, so a `require` above the call gets the real module and a factory may read a variable assigned before the `require` that runs it. A required project file whose extension no transform takes (a `.snap` file, a `.conf` file) runs as CommonJS instead of failing with `TRANSFORM_UNSUPPORTED_FILE`.
