# The normalized-json report

`--reporter normalized-json` (and `['normalized-json', { … }]` in `run()`, and `normalizedJsonReporter` from `provino/reporters`) writes one JSON document when the run ends. It holds every test file, every test, the errors and the console output the run produced, in a shape that does not depend on the runner. Use it to feed a dashboard, diff two runs, or script against results.

This page is the schema. [Output](output.md) says where the document goes: to stdout, or to the file named by `--outputFile`. Under `provino jest`, `--json` is Jest's own document and is not this one.

## Version

The document says `"schemaVersion": 1`. Version 1 is a promise:

- A field listed here keeps its name, its type and its meaning.
- Provino may add a field, or a value to a closed list below (a new `skipReason`, say), without changing the version. Read a document by the fields you know and ignore the ones you don't, and treat a value outside a list as "other".
- Removing a field, renaming one, changing a type or a meaning, or making an optional field required is a breaking change. It ships as `schemaVersion: 2`, in a major release of Provino. A reader that checks `schemaVersion` can tell the two apart before it reads anything else.

The document is pretty-printed JSON, two spaces, with a trailing newline. Key order is not part of the promise.

## The unstable outputs

Two other outputs have **no format promise**:

- **`blob`** (`--reporter blob`, `blob-report/*.jsonl`) is a file for `--merge-reports` to read back, and nothing else. It is locked to one Provino version: a merge refuses blobs written by another. Do not parse it.
- **`html`** (`--reporter html`) is a page for people. Its location and the `outputFile` option are stable. Its markup, its embedded data and its script are not, and any release may change them.

`junit` is bounded by the JUnit XSD it is validated against.

## The report

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | `1` | The schema version. Always present. |
| `runner` | string | Who produced the run: `provino:<dialect>`, where the dialect is `jest` for a Jest project and `neutral` for a native one. |
| `runnerVersion` | string | The version of `provino` that wrote it. |
| `suite` | string | A name for what was run. Under `provino run` it is the name of the project's root directory, or the `suite` option when you give one. |
| `startedAt` | string | When the run started, as an ISO 8601 timestamp. |
| `env` | object | The machine, below. |
| `files` | array | One entry per test file that ended, sorted by `file`. Below. |
| `snapshots` | object | The run's snapshot totals and files. Absent when the run reported no snapshot information. Below. |
| `runErrors` | array of error | Errors that belong to no file: an unhandled error tied to no test file, and every error a reporter raised. Empty when there are none. |
| `success` | boolean | `true` when no file failed or crashed, `runErrors` holds nothing that fails the run, and the run ran to its end. `false` otherwise, including an interrupted run (a signal) and a run the orchestrator failed on its snapshots with every file green. It agrees with the exit code. |

Under a policy that ignores unhandled errors (the orchestrator's `unhandledErrors: 'ignore'`), an unhandled error is still recorded in `fileError` or `runErrors`, but it fails neither its file nor `success`.

### `env`

Always present, and every field in it is.

| Field | Type | Meaning |
| --- | --- | --- |
| `os` | string | `process.platform`. |
| `osRelease` | string | The kernel release. |
| `arch` | string | The CPU architecture. |
| `cpuModel` | string | The first CPU's model, or `unknown`. |
| `cpuCount` | number | Logical cores. |
| `memoryMb` | number | Total memory in MiB. |
| `node` | string | `process.version`. |
| `runners` | object | Each runner's version by name: `{ "provino": "1.0.0" }`. |
| `ci` | boolean | Whether this was a CI run. It is the run's own answer (`--ci`, or the `CI` variable), so it agrees with what the run did. |

### `files[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `file` | string | The test file's path, POSIX, relative to the project root. |
| `status` | string | `passed`, `failed`, `crashed` or `skipped`. `crashed` is a file whose worker died, or one that failed with no test at all (a syntax error, a missing import). `failed` is a file with a failing test, a failing hook, or an unhandled error charged to it. |
| `fileError` | error | The file's own errors, joined into one. Present on a `crashed` or `failed` file, and on any file an unhandled error was charged to. Absent otherwise. |
| `tests` | array | The file's tests in declaration order. Empty for a crashed file, and for a file whose snapshots could not be written after its tests ended. |
| `console` | array of console entry | Console output no test owns: written at import time, or in a suite's or the file's `beforeAll`/`afterAll`. Absent when there is none. |
| `durationMs` | number | How long the file took. |

### `files[].tests[]`

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | object | The test's identity: `file` (as above), `path` (the describe titles, then the test's title, as an array of strings, never joined) and `dupIndex` (0-based among tests with the same file and path, in declaration order). |
| `status` | string | `passed`, `failed`, `skipped`, `todo` or `notRun`. `notRun` is a test that was collected but never finished: its worker died, or the run was interrupted. An error charged to a test after it ended fails it, whatever it ended as. |
| `skipReason` | string | Why a `skipped` test was skipped: `modifier` (`skip`), `only-filter`, `name-filter` (`-t`), `condition`, `dynamic`, `cancelled` or `unknown`. Absent for any other status, and for a test failed by a late error. |
| `errors` | array of error | The test's errors. Empty for a test that did not fail. Always present. |
| `passingAssertions` | number | How many assertions passed. Absent for a `notRun` test. |
| `retries` | number | How many times the test was retried, at least 1. Absent when it was not retried, and when it repeated (`repeats`) and the run has no per-attempt record. |
| `durationMs` | number | The test's time. Recorded, never to be compared. Absent for a `notRun` test. |
| `location` | object | `{ line, column }`, 1-based, where the test is declared. Absent when the runtime has no location for the test. |
| `console` | array of console entry | Console output written while the test ran, its each-hooks included. Absent when there is none. |
| `expectedToFail` | `true` | Present only for a test declared to fail (`test.failing`, `test.fails`). |

### Error

| Field | Type | Meaning |
| --- | --- | --- |
| `name` | string | The error's class name (`Error`, `TypeError`, `AssertionError`). Absent when it has none. |
| `message` | string | The message with terminal colour codes removed. |
| `matcher` | string | The matcher that failed (`toBe`, `toEqual`), when the failure came from one. |
| `raw` | string | The error's stack, or its message when it has no stack. For drill-down: do not compare it between runs or machines, since it holds paths. |

When several errors are joined (a file's `fileError`), the first one's `name` and `matcher` are kept and the messages and raw texts are joined with a newline.

The schema's type also has `userFrame` and `diff`. The `normalized-json` reporter does not write them today, so do not rely on their being there.

### Console entry

| Field | Type | Meaning |
| --- | --- | --- |
| `stream` | string | `stdout` or `stderr`. |
| `level` | string | The `console` method (`log`, `warn`, `error`, …). Absent for a direct write to `process.stdout` or `process.stderr`. |
| `text` | string | One line. A multi-line write is one entry per line, and a trailing newline ends the last line rather than adding an empty one, so `console.log('')` is one empty line. |

### `snapshots`

| Field | Type | Meaning |
| --- | --- | --- |
| `counters` | object | `added`, `matched`, `unmatched`, `updated`, `unchecked` (obsolete snapshots the run did not check), `total`, `filesAdded`, `filesRemoved`, `filesUnmatched` and `filesUpdated`, all numbers. |
| `files` | array | Each `.snap` file the run left on disk, sorted by path: `file` (POSIX, relative to the project root) and `sha256` (the hex hash of its bytes). A file that cannot be read is left out. |

## What is not in it

The schema's type has a `trace` on a file (a hook-and-test trace). Provino does not write it. Durations, retry counts and `raw` are recorded for reading, and a tool that compares two runs should leave them out.
