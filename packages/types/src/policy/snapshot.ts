import type { JsonValue } from '../clone-safe.ts'
import type { SnapshotSerializer } from '../extensions.ts'
import type { Behaviour } from './behaviour.ts'

/**
 * Builds a snapshot's key from the test's full name and its 1-based count in that test.
 * @public
 */
export type SnapshotKey = (fullName: string, count: number) => string

/**
 * Reads a snapshot's key back to the name of the test it belongs to: the inverse of
 * `SnapshotKey`. The key always ends with a space and its count.
 * @public
 */
export type SnapshotKeyToTestName = (key: string) => string

/**
 * Resolves a test file's snapshot file path.
 * @public
 */
export type ResolveSnapshotPath = (testPath: string, extension: string) => string

/**
 * A snapshot serializer in pretty-format's old shape: `print` instead of `serialize`
 * (`jest-serializer-vue` is one).
 * @public
 */
export interface LegacySnapshotSerializer {
  /** Whether this serializer handles `value`. */
  test(value: unknown): boolean
  /** Returns the text for a value `test` accepted. */
  print(...rest: never[]): string
}

/**
 * A pretty-format plugin for snapshots, in either shape.
 * @public
 */
export type SnapshotPlugin = SnapshotSerializer | LegacySnapshotSerializer

/**
 * What a dialect's printer is asked to serialize with.
 * @public
 */
export interface SnapshotSerializeOptions {
  /**
   * The pretty-format options: `escapeString`, `printBasicPrototype`, `maxOutputLength` (left out
   * when the policy has none) and whatever else `snapshotFormat` sets.
   */
  readonly format: Readonly<Record<string, unknown>>
  /** Project and test serializers, the one added last first. The printer tries its own after them. */
  readonly plugins: readonly SnapshotPlugin[]
}

/**
 * What a snapshot matcher knows about the call when it needs a message.
 * @public
 */
export interface SnapshotMessageInfo {
  /** The snapshot matcher that was called. */
  readonly matcherName: string
  /** Whether the snapshot is written in the test's source. */
  readonly isInline: boolean
  /** The hint, or `''`. */
  readonly hint: string
  /** The test's full name, without the hint. */
  readonly currentTestName: string
  /** The snapshot's key in the `.snap` file. */
  readonly key: string
  /** The 1-based count of this snapshot in its test. */
  readonly count: number
  /** Whether diffs show every line. */
  readonly expand: boolean
  /** The stored snapshot, without the extra line breaks; `undefined` when there is none. */
  readonly expected: string | undefined
  /** The received value, serialized, without the extra line breaks. */
  readonly actual: string
  /** The received value itself. */
  readonly received: unknown
  /** The property matchers, when the call had them. */
  readonly properties?: object
}

/**
 * The text of a failed snapshot matcher: every word comes from the dialect.
 * @public
 */
export interface SnapshotMessages {
  /** A stored snapshot that differs from the received value. */
  mismatch(info: SnapshotMessageInfo): string
  /** No stored snapshot, and the update mode doesn't write one (CI). */
  notWritten(info: SnapshotMessageInfo): string
  /** The received object doesn't match the property matchers. */
  propertiesMismatch(info: SnapshotMessageInfo): string
  /**
   * The error of an inline snapshot that must be written when its call's stack has no frame to put
   * it at: the dialect's own, as its runner throws it (Jest: a plain `Error`, `Jest: Couldn't
   * infer stack frame for inline snapshot.`). Left out, the engine throws its own
   * `SNAPSHOT_NO_INLINE_FRAME`.
   */
  noInlineFrame?(): Error
}

/**
 * A dialect's snapshot engine: its pretty-format with its own built-in plugins, and its words.
 * @public
 */
export interface SnapshotPrinter {
  /** Serializes with the engine's pretty-format. The caller adds the extra line breaks. */
  serialize(value: unknown, options: SnapshotSerializeOptions): string
  /** The dialect's wording of snapshot failures. */
  readonly messages: SnapshotMessages
}

/**
 * Returns the dialect's snapshot printer (`@provino/snapshot` loads it once per worker).
 * @public
 */
export type SnapshotPrinterFactory = () => SnapshotPrinter

/**
 * An inline snapshot to write into a source file: the call's place (the matcher's name, where a
 * stack frame puts it) and the serialized text. It rides on `SnapshotFileReport.inline` from the
 * worker to the coordinator, which writes each source file once.
 * @public
 */
export interface InlineSnapshotEdit {
  /** The source file, an absolute path. */
  readonly file: string
  /** 1-based. */
  readonly line: number
  /** 0-based: the column of the matcher's name (`toMatchInlineSnapshot`). */
  readonly column: number
  /** The serialized value, with the extra line breaks. */
  readonly snapshot: string
  /**
   * The identity of the text the worker loaded `file` from, which `line` and `column` are
   * positions in (`inlineSourceHash` of `@provino/snapshot`). Absent when the worker can't tell;
   * the coordinator then writes the edit only into a file this run hasn't written yet.
   */
  readonly sourceHash?: string
}

/**
 * What a writer is told about the project.
 * @public
 */
export interface InlineSnapshotWriteOptions {
  /** The project root. */
  readonly rootDir: string
  /** The formatter's module, an absolute path, or `null` for none (`SnapshotPolicy.inline.prettierPath`). */
  readonly prettierPath: string | null
}

/**
 * Writes a run's inline snapshots into one source file's text, every edit of that file at once.
 * It throws the dialect's own error when the edits can't be placed; the test file that asked for
 * them then fails. It returns the warnings to print (an unsupported formatter).
 * @public
 */
export type InlineSnapshotWriter = (
  edits: readonly InlineSnapshotEdit[],
  options: InlineSnapshotWriteOptions,
) => Promise<readonly string[]>

/**
 * Returns a dialect's inline snapshot writer (the coordinator loads it once per run).
 * @public
 */
export type InlineSnapshotWriterFactory = () => InlineSnapshotWriter

/**
 * A project's snapshot paths both ways, checked for consistency (Jest's `SnapshotResolver`).
 * @public
 */
export interface SnapshotResolver {
  /** The snapshot file for a test file. */
  resolveSnapshotPath(testPath: string): string
  /** The test file for a snapshot file. */
  resolveTestPath(snapshotPath: string): string
  /** A test path used to check that the two functions are inverses of each other. */
  readonly testPathForConsistencyCheck: string
}

/**
 * Builds a resolver from a project's own resolver module (its exports, as loaded) and the snapshot
 * extension. Throws the dialect's error for a module that lacks a member or doesn't invert itself.
 * @public
 */
export type SnapshotResolverFactory = (exports: unknown, extension: string) => SnapshotResolver

/**
 * One snapshot assertion (`SnapshotViewSource.match`), made by the snapshot matchers or through a
 * dialect's view.
 * @public
 */
export interface SnapshotViewMatchOptions {
  /** The test's full name, with the hint joined on. */
  readonly testName: string
  /**
   * The test attempt that takes the snapshot (`SnapshotViewSource.currentTestId`), so a retry
   * takes back what the attempt did; absent outside a test.
   */
  readonly testId?: string | undefined
  /** The value to compare. */
  readonly received: unknown
  /** The snapshot's key; absent or `''`, the policy's key of the name and its count. */
  readonly key?: string | undefined
  /** The snapshot written in the source, for an inline assertion. */
  readonly inlineSnapshot?: string | undefined
  /** Whether the snapshot is written in the test's source. */
  readonly isInline: boolean
  /** The test is expected to fail: a mismatch keeps what is stored. */
  readonly testFailing?: boolean | undefined
  /**
   * The call's stack, its first frame the call (the worker's stacks are source-mapped): where an
   * inline snapshot that must be written goes. Called only then, synchronously within `match`.
   */
  readonly stack?: (() => string) | undefined
}

/**
 * How an assertion made through a dialect's view went.
 * @public
 */
export interface SnapshotViewMatchResult {
  /** Whether the received value matched. */
  readonly pass: boolean
  /** The 1-based count of this snapshot in its test name. */
  readonly count: number
  /** The snapshot's key in the `.snap` file. */
  readonly key: string
  /** The received value, serialized, without the extra line breaks; `''` on a pass. */
  readonly actual: string
  /** The stored snapshot, without the extra line breaks; `undefined` when there is none. */
  readonly expected: string | undefined
}

/**
 * What a snapshot view is built over: the running file's snapshot state
 * (`@provino/snapshot/runtime`'s `SnapshotState`), as far as a matcher outside Provino may reach
 * it. The four counts are the ones the file's report and the run's totals add up, so a write to
 * one is a snapshot written, matched, failed or updated.
 * @public
 */
export interface SnapshotViewSource {
  /** Snapshots written in this file. */
  added: number
  /** Snapshots that matched the stored ones. */
  matched: number
  /** Snapshots that failed. */
  unmatched: number
  /** Stored snapshots rewritten (`-u`). */
  updated: number
  /** Whether diffs show every line. */
  expand: boolean
  /** What may be written: `all` (`-u`), `new`, or `none` (CI). */
  readonly update: 'all' | 'new' | 'none'
  /**
   * How many snapshots each test name has taken, the live map the state numbers keys from: a count
   * set here is the number the next snapshot of that name follows.
   */
  readonly liveCounters: Map<string, number>
  /** The file's snapshot file. */
  readonly snapshotPath: string
  /** The pretty-format options the state serializes with, one object for the file. */
  readonly serializeFormat: Readonly<Record<string, unknown>>
  /**
   * The id of the test attempt running now, as the snapshot matchers' own state names it, or
   * `undefined` outside a test. A view passes it to `match` and `fail`, so a snapshot taken
   * through it belongs to the attempt, as one the snapshot matchers take does.
   */
  currentTestId(): string | undefined
  /** Compares a value with its stored snapshot, and writes it when the update mode says to. */
  match(options: SnapshotViewMatchOptions): SnapshotViewMatchResult
  /** A snapshot that couldn't be taken: the count moves on and the key is checked. Returns the key. */
  fail(testName: string, testId?: string, key?: string): string
  /** Marks a test's stored snapshots as checked, so they are not reported obsolete. */
  markCheckedForTest(testName: string): void
  /**
   * Takes back what was recorded under an attempt id passed to `match` and `fail`: its counts, the
   * snapshots it wrote, the keys it checked and its counters. An id nothing was recorded under
   * takes nothing back.
   */
  clearTest(testId: string): void
  /** How many stored snapshots no test has checked yet. */
  getUncheckedCount(): number
  /** The keys of those snapshots. */
  getUncheckedKeys(): string[]
}

/**
 * Builds the object a matcher finds as `this.snapshotState`, over the file's state. It runs in the
 * worker once per test file; the snapshot matchers still reach the state itself.
 * @public
 */
export type SnapshotViewFactory = (state: SnapshotViewSource) => object

/**
 * The `snapshot` slice, read by `@provino/snapshot`.
 * @public
 */
export interface SnapshotPolicy {
  // research: track-01 L215, track-07 L468, track-11 L520
  /**
   * First line of a `.snap` file. Jest: `// Jest Snapshot v1, https://jestjs.io/docs/snapshot-testing`.
   * Vitest: `// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html`.
   */
  readonly header: string
  /**
   * Other first lines a `.snap` file may have that are read as if they were `header`: the file's
   * snapshots are used, and a run that writes the file writes `header`. Any other first line is
   * an outdated header, as before. Provino's own key. Jest: Jest 29's
   * `// Jest Snapshot v1, https://goo.gl/fbAQLP`. Vitest: none.
   */
  readonly legacyHeaders: readonly string[]
  // research: track-01 L216
  /**
   * Builds snapshot keys. Jest: `` `${name} ${n}` `` with each line break in the name (`\r\n`,
   * `\r`, `\n`) written escaped. Vitest: `` `${name} ${n}` ``.
   */
  readonly key: Behaviour<SnapshotKey>
  /**
   * Reads a key back to its test's name, which decides whether a stored snapshot of a test that
   * did not run to its end is obsolete. Jest: the count goes and every escaped line break is a
   * line break again. Vitest: the count goes.
   */
  readonly keyToTestName: Behaviour<SnapshotKeyToTestName>
  // research: track-07 L469
  /** Joins name parts inside a snapshot key. Jest: `' '`. Vitest: `' > '`. */
  readonly keyJoin: string
  // research: track-07 L469
  /** Joins a snapshot hint to its name. Jest: `': '`. Vitest: `' > '`. */
  readonly hintJoin: string
  // research: track-01 L217
  /** Snapshot directory name. Jest: `__snapshots__`. Vitest: the same. */
  readonly dirName: string
  // research: track-01 L217
  /** Snapshot file extension. Jest: `.snap`. Vitest: the same. */
  readonly extension: string
  // research: track-01 L218, track-07 L474
  /**
   * pretty-format options for snapshots. `maxOutputLength` is Provino's addition (`null` = unlimited).
   * Jest: `escapeString` `false`, `printBasicPrototype` `false`, no limit.
   * Vitest: the same, `maxOutputLength` 2**27.
   */
  readonly format: {
    readonly escapeString: boolean
    readonly printBasicPrototype: boolean
    readonly maxOutputLength: number | null
    /**
     * The other pretty-format options a project's `snapshotFormat` sets (`indent`, `maxDepth`,
     * `min`, ...), passed to the printer as they are. Both dialects: none. Provino's own key.
     */
    readonly extra: Readonly<Record<string, JsonValue>>
  }
  // research: track-01 L219
  /** Snapshot serializer modules, each with a default-exported pretty-format plugin. Jest: user list. Vitest: user list. */
  readonly serializers: readonly string[]
  // research: track-01 L220, track-07 L472
  /**
   * Whether obsolete snapshots fail the run, locally (update mode `new`) and when nothing may be
   * written (`none`, CI); a run that rewrites (`all`, `-u`) never fails on them. Jest: `true` / `true`. Vitest: `false` / `true`.
   */
  readonly obsolete: { readonly failLocal: boolean; readonly failCI: boolean }
  // T11.16 records it.
  /**
   * Whether a run looks for snapshot files no test file has, after its files ran (Jest's
   * `cleanup`): `report` counts them as removed files (and deletes them under `all`), `ignore`
   * leaves them. Jest: `report`. Vitest: `ignore` until what it does is recorded. Provino's
   * own key.
   */
  readonly obsoleteFiles: 'report' | 'ignore'
  // D61.
  /**
   * When a snapshot that differs from the stored one fails its test. `end-of-test`: the matcher
   * records the failure and the test goes on, failing when it ends (Jest's snapshot matchers call
   * `dontThrow()` first). `throw`: the call throws, as any failed matcher does (Vitest). Jest and neutral: `end-of-test`. Vitest: `throw`.
   */
  readonly mismatch: 'end-of-test' | 'throw'
  // research: track-01 L220, track-07 L473
  /** Snapshot update mode in CI. Jest: `none`. Vitest: `none`. */
  readonly ciUpdate: 'new' | 'none'
  // research: track-07 L473
  /** An environment variable that turns on snapshot updates, or `null`. Jest: `null`. Vitest: `'UPDATE_SNAPSHOT'`. */
  readonly updateEnvVar: string | null
  // research: track-07 L470
  /** How a thrown error is stored by `toThrowErrorMatchingSnapshot`. Jest: `message`. Vitest: `error`. */
  readonly throwErrorBody: 'message' | 'error'
  // research: track-07 L471
  /**
   * Inline snapshot layout: indentation, and whether Prettier formats the edit.
   * Jest: `column0`, Prettier from `prettierPath`. Vitest: `call`, none.
   */
  readonly inline: {
    readonly indent: 'column0' | 'call'
    readonly formatter: 'prettier' | 'none'
    // T7.11 builds the Vitest half.
    /**
     * Writes inline snapshots into the source, in the coordinator, or `null`: an inline snapshot
     * that would be written fails instead. Jest: `@provino/dialect-jest/internal/inline-snapshots`
     * `jestInlineSnapshotWriter`. Vitest: `null` until the Vitest writer exists. Provino's own key.
     */
    readonly writer: Behaviour<InlineSnapshotWriterFactory> | null
    /**
     * The project's formatter, an absolute path, or `null` for none. Jest: the config's
     * `prettierPath`, resolved by the reader (`null` when Prettier is not installed). Vitest:
     * `null`. Provino's own key, filled from project data.
     */
    readonly prettierPath: string | null
  }
  /**
   * The dialect's snapshot printer (its pretty-format and its messages), or `null` for none: a
   * snapshot matcher then fails with `SNAPSHOT_NO_PRINTER`. Jest: `pretty-format` 30.5. Vitest:
   * `@vitest/pretty-format` 5.0. Provino's own key.
   */
  readonly printer: Behaviour<SnapshotPrinterFactory> | null
  // research: track-07 L475
  /** Custom snapshot path resolver, or `null` for `<dir>/<dirName>/<file><extension>`. Jest: `snapshotResolver`. Vitest: `resolveSnapshotPath`. */
  readonly resolvePath: Behaviour<ResolveSnapshotPath> | null
  // T11.16 owns `resolveSnapshotPath`.
  /**
   * Builds the resolver of a project that names its own resolver module
   * (`SerializedProjectConfig.snapshotResolver`), or `null`: such a project is refused. Jest:
   * `@provino/dialect-jest/internal/runtime` `jestSnapshotResolver` (`SnapshotResolver.ts`). Vitest: `null`
   * (its `resolveSnapshotPath` is not read yet). Provino's own key.
   */
  readonly resolverFactory: Behaviour<SnapshotResolverFactory> | null
  // T7.6 records it.
  /**
   * The shape a matcher's `this.snapshotState` has, or `null` for the file's snapshot state
   * itself. Jest: `@provino/dialect-jest/internal/runtime` `jestSnapshotStateView`, the members of
   * jest-snapshot 30.5's `SnapshotState` that a matcher outside Jest reads, writes and calls
   * (`_counters`, `_updateSnapshot`, the four counts, `match`, `fail`, ...: jest-image-snapshot,
   * and jest-snapshot's own matchers called from a custom one). Vitest: `null` until what its matchers read
   * is recorded. Provino's own key.
   */
  readonly contextView: Behaviour<SnapshotViewFactory> | null
}
