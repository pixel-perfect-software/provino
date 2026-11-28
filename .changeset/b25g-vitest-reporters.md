---
"provino": patch
"@provino/dialect-vitest": patch
---

`provino vitest` builds Vitest 5.0.5's `junit` and `github-actions` reporters and hosts custom reporter modules. `--reporter=junit` (or `reporters: [['junit', options]]`) writes Vitest's JUnit document, with every option of Vitest's reporter (`suiteName`, `classnameTemplate`, `titleTemplate`, `suiteNameTemplate`, `ancestorSeparator`, `includeConsoleOutput`, `addFileAttribute`, `hostname`, `stackTrace`, `stdout`, `outputFile`), to the reporter's `outputFile`, `--outputFile.junit` or `.vitest/junit/output.xml`. `--reporter=github-actions` prints Vitest's error annotations and appends its job summary to `GITHUB_STEP_SUMMARY`. A reporter module (`--reporter=./my-reporter.ts`, a package name, or `reporters: [['./my-reporter.ts', options]]`) and a reporter object placed in the config get Vitest's reporter hooks in Vitest's order, with the reported test modules, suites and cases; beside `default` and `json` too. Before, each of these was refused.
