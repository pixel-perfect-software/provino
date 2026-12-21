---
'provino': patch
---

Each test file now gets a console object of its own, as Jest gives each file a new console. Before, every file a worker ran shared one console object, so a file that replaced a method on it (`console.warn = jest.fn()`, as a helper that never puts console methods back does) left that mock for every later file of the worker, and a later `jest.spyOn(console, 'warn')` found it and kept counting calls across tests and files. A file's console has its methods as its own properties, as a Node console has, so `{ ...console }` still copies them, and a `node_modules` package that keeps `console` as it loads (`const logger = console`) is evaluated again for each file, so each file's spy hears its calls. A worker at isolation `none`, whose files share everything, keeps one console object for all its files, so an environment set up once still logs to the console a later file spies on.
