# @provino/reporters

## 0.1.0

### Minor Changes

- 37b668a: `provino run` and `provino jest` gain `--tree` and `--map`, which print a folder tree of the run and a status map of every file in Provino's own output. With no reporter named they choose the `provino` reporter, and beside other named reporters they are a usage error.

### Patch Changes

- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- c8e34ba: `--reporter html` (and `reporters: ['html']`, or `['html', { outputFile }]`) writes a self-contained HTML report at the end of the run: a searchable test tree, a status map, time by folder and a per-worker timeline, in one file that loads and requests nothing. It goes to `--outputFile` when `html` is the only document reporter, else to `provino-report.html` in the project root, and never to stdout; `@provino/reporters/html` is its entry.
- 7f05c04: The `provino` reporter, Provino's own live output, is what an interactive terminal gets when no reporter is named, under `provino run` and `provino jest`: a terminal that is not CI, not an agent's and not `TERM=dumb`, outside watch mode and without `--verbose`. Pipes, CI, agents, editors, watch mode, `--verbose` and any named reporter keep Jest's text. `ReporterChoice` gains `'provino'` and `['provino', { tree?, map? }]` (the views come later) and the reserved `'html'` and `['html', { outputFile? }]` (a usage error until the HTML report is built). `RunOptions.emoji: false` and `--no-emoji` (also taken by `provino jest`, before Jest's parser) give plain symbols. The reporter's code is its own chunk of the bundle, loaded only when it is chosen. The cursor it hides is shown again on `exit`, so a `process.exit` (`--forceExit`, a second signal) leaves the terminal as it was.
  
  `@provino/dialect-jest`: the config reader takes `hostReporters` (`NormalizeOptions`), names it keeps bare in `reporters` and `--reporters` instead of resolving them as modules, and `jestReporterPlan` takes them as `{ hostReporters }` and plans each as a `host` step (`JestReporterStep`). A path such as `./provino` is still a module.
  
  `@provino/reporters`: the `provino` reporter keeps a file's counts when the next file starts on the same worker before it has ended, as a run in band does.
  
  The `provino` reporter's own layout carries what the flags ask for: the seed (`--showSeed`, `--randomize`) and every snapshot outcome (failed, written, updated, obsolete, obsolete or removed files) in the end card, with the command that updates them, each file's snapshot outcome under its line, and its heap after its time (`--logHeapUsage`). One rule chooses it under both commands, Jest's single-file rule included: a run of one file that rule lists keeps the listing. While it draws, the process's own writes to a terminal stdout or stderr (`--pool inline`, in band) go above the footer; its terminal is put back on a throw, before a global-setup failure is printed, and on a signal nothing else handles, which is then raised again.
- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
- Updated dependencies [22f6272]
- Updated dependencies [ad3db57]
- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [a0569b8]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [ba5e5f7]
- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [ddb10bf]
- Updated dependencies [646c3e3]
- Updated dependencies [646c3e3]
- Updated dependencies [4534450]
- Updated dependencies [475232b]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [14850e9]
- Updated dependencies [7a650ed]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [d015c8e]
- Updated dependencies [a602762]
- Updated dependencies [519a96a]
- Updated dependencies [dd8b08f]
- Updated dependencies [cffb867]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d43672a]
- Updated dependencies [feb5543]
- Updated dependencies [d464f91]
- Updated dependencies [133727f]
- Updated dependencies [a56ca80]
- Updated dependencies [3872fb2]
- Updated dependencies [6186141]
- Updated dependencies [fe9ad4f]
- Updated dependencies [a2764b2]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [26ed357]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
- Updated dependencies [beec654]
- Updated dependencies [4f255d8]
- Updated dependencies [40d09d1]
- Updated dependencies [a21fdff]
  - @provino/types@0.1.0

## 0.1.0-rc.17

### Patch Changes

- @provino/types@0.1.0-rc.17

## 0.1.0-rc.16

### Patch Changes

- Updated dependencies [7a650ed]
- Updated dependencies [519a96a]
- Updated dependencies [feb5543]
- Updated dependencies [40d09d1]
  - @provino/types@0.1.0-rc.16

## 0.1.0-rc.15

### Patch Changes

- Updated dependencies [a0569b8]
- Updated dependencies [d43672a]
- Updated dependencies [beec654]
  - @provino/types@0.1.0-rc.15

## 0.1.0-rc.14

### Patch Changes

- @provino/types@0.1.0-rc.14

## 0.1.0-rc.13

### Patch Changes

- Updated dependencies [ad3db57]
  - @provino/types@0.1.0-rc.13

## 0.1.0-rc.12

### Patch Changes

- 22f6272: Work a native jsdom file left queued no longer fails its last test with `window is not defined`. When the file's window is about to close, the worker runs the file's pending `setImmediate` and 0 ms `setTimeout` work while the window is still there (at most 50 turns or 50 ms), so a React commit that lands as the test ends runs, and React's scheduler still works in the next files. Then it clears the file's `setImmediate` and `setTimeout` work that is still pending, so none of it fires into the next file. Intervals and message ports are left alone, since a package shared by the worker's files may keep them. The new policy key is `orchestrator.windowFileWork` (`drain-then-cancel` for native projects, `outlives-file` for the Jest and Vitest dialects, which keep their behaviour). A timer cleared by its numeric id or through `node:timers` no longer holds up the wait, and a timeout that fired and was `refresh()`ed is still cleared. The default reporter now prints a dependency's stack frames for an error whose every frame is a dependency's or Node's, where it used to print none; where the error happened (a GitHub Actions annotation, the `provino` reporter's location) still comes from the user's own frames only.
- Updated dependencies [22f6272]
  - @provino/types@0.1.0-rc.12

## 0.1.0-rc.11

### Patch Changes

- Updated dependencies [514f338]
- Updated dependencies [bb82b45]
- Updated dependencies [8660a21]
- Updated dependencies [cfb5974]
  - @provino/types@0.1.0-rc.11

## 0.1.0-rc.10

### Patch Changes

- Updated dependencies [43cab28]
- Updated dependencies [921fde7]
  - @provino/types@0.1.0-rc.10

## 0.1.0-rc.9

### Patch Changes

- Updated dependencies [6e68b21]
- Updated dependencies [6e68b21]
  - @provino/types@0.1.0-rc.9

## 0.1.0-rc.8

### Patch Changes

- Updated dependencies [4534450]
  - @provino/types@0.1.0-rc.8

## 0.1.0-rc.7

### Patch Changes

- c8e34ba: `--reporter html` (and `reporters: ['html']`, or `['html', { outputFile }]`) writes a self-contained HTML report at the end of the run: a searchable test tree, a status map, time by folder and a per-worker timeline, in one file that loads and requests nothing. It goes to `--outputFile` when `html` is the only document reporter, else to `provino-report.html` in the project root, and never to stdout; `@provino/reporters/html` is its entry.
- Updated dependencies [28c95d9]
- Updated dependencies [5a4dce2]
- Updated dependencies [9f7b73d]
- Updated dependencies [7daea04]
- Updated dependencies [c730222]
- Updated dependencies [ba5e5f7]
- Updated dependencies [ecc8972]
- Updated dependencies [55de21e]
- Updated dependencies [c2970a6]
  - @provino/types@0.1.0-rc.7

## 0.1.0-rc.6

### Patch Changes

- @provino/types@0.1.0-rc.6

## 0.1.0-rc.5

### Patch Changes

- @provino/types@0.1.0-rc.5

## 0.1.0-rc.4

### Patch Changes

- @provino/types@0.1.0-rc.4

## 0.1.0-rc.3

### Patch Changes

- @provino/types@0.1.0-rc.3

## 0.1.0-rc.2

### Patch Changes

- Updated dependencies [d015c8e]
  - @provino/types@0.1.0-rc.2

## 0.1.0-rc.1

### Patch Changes

- @provino/types@0.1.0-rc.1

## 0.1.0-rc.0

### Minor Changes

- 37b668a: `provino run` and `provino jest` gain `--tree` and `--map`, which print a folder tree of the run and a status map of every file in Provino's own output. With no reporter named they choose the `provino` reporter, and beside other named reporters they are a usage error.

### Patch Changes

- 7f05c04: The `provino` reporter, Provino's own live output, is what an interactive terminal gets when no reporter is named, under `provino run` and `provino jest`: a terminal that is not CI, not an agent's and not `TERM=dumb`, outside watch mode and without `--verbose`. Pipes, CI, agents, editors, watch mode, `--verbose` and any named reporter keep Jest's text. `ReporterChoice` gains `'provino'` and `['provino', { tree?, map? }]` (the views come later) and the reserved `'html'` and `['html', { outputFile? }]` (a usage error until the HTML report is built). `RunOptions.emoji: false` and `--no-emoji` (also taken by `provino jest`, before Jest's parser) give plain symbols. The reporter's code is its own chunk of the bundle, loaded only when it is chosen. The cursor it hides is shown again on `exit`, so a `process.exit` (`--forceExit`, a second signal) leaves the terminal as it was.
  
  `@provino/dialect-jest`: the config reader takes `hostReporters` (`NormalizeOptions`), names it keeps bare in `reporters` and `--reporters` instead of resolving them as modules, and `jestReporterPlan` takes them as `{ hostReporters }` and plans each as a `host` step (`JestReporterStep`). A path such as `./provino` is still a module.
  
  `@provino/reporters`: the `provino` reporter keeps a file's counts when the next file starts on the same worker before it has ended, as a run in band does.
  
  The `provino` reporter's own layout carries what the flags ask for: the seed (`--showSeed`, `--randomize`) and every snapshot outcome (failed, written, updated, obsolete, obsolete or removed files) in the end card, with the command that updates them, each file's snapshot outcome under its line, and its heap after its time (`--logHeapUsage`). One rule chooses it under both commands, Jest's single-file rule included: a run of one file that rule lists keeps the listing. While it draws, the process's own writes to a terminal stdout or stderr (`--pool inline`, in band) go above the footer; its terminal is put back on a throw, before a global-setup failure is printed, and on a signal nothing else handles, which is then raised again.
- Updated dependencies [063753f]
- Updated dependencies [dbe800f]
- Updated dependencies [e79a080]
- Updated dependencies [f6e0ab6]
- Updated dependencies [73dbb1b]
- Updated dependencies [983f094]
- Updated dependencies [0b12a9f]
- Updated dependencies [7c3711a]
- Updated dependencies [4feaef4]
- Updated dependencies [a9571da]
- Updated dependencies [26ed357]
- Updated dependencies [26ed357]
- Updated dependencies [ddb10bf]
- Updated dependencies [646c3e3]
- Updated dependencies [646c3e3]
- Updated dependencies [475232b]
- Updated dependencies [5ec4d3b]
- Updated dependencies [209f097]
- Updated dependencies [3872fb2]
- Updated dependencies [14850e9]
- Updated dependencies [c5230cd]
- Updated dependencies [493ebff]
- Updated dependencies [929e910]
- Updated dependencies [09fc2b2]
- Updated dependencies [a43cb01]
- Updated dependencies [f7a629d]
- Updated dependencies [f7a629d]
- Updated dependencies [a602762]
- Updated dependencies [dd8b08f]
- Updated dependencies [cffb867]
- Updated dependencies [9a55f65]
- Updated dependencies [2da1a4b]
- Updated dependencies [d464f91]
- Updated dependencies [133727f]
- Updated dependencies [a56ca80]
- Updated dependencies [3872fb2]
- Updated dependencies [6186141]
- Updated dependencies [fe9ad4f]
- Updated dependencies [a2764b2]
- Updated dependencies [1f0842e]
- Updated dependencies [3a87631]
- Updated dependencies [d3d0649]
- Updated dependencies [26ed357]
- Updated dependencies [4f255d8]
- Updated dependencies [a21fdff]
  - @provino/types@0.1.0-rc.0
