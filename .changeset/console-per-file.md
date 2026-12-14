---
'provino': patch
---

Each test file now gets a console object of its own, as Jest gives each file a new console. Before, every file a worker ran shared one console object, so a file that replaced a method on it (`console.warn = jest.fn()`, as a helper that never puts console methods back does) left that mock for every later file of the worker, and a later `jest.spyOn(console, 'warn')` found it and kept counting calls across tests and files. A file's console has its methods as its own properties, as a Node console has, so `{ ...console }` still copies them, and a package that kept an earlier file's console still logs to the running file.
