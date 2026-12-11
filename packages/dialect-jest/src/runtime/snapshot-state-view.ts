// `snapshot.contextView` (B23e, D128, compat): what a matcher finds as `this.snapshotState` under
// Jest. jest-snapshot 30.5.2's `SnapshotState` (State.ts) is the object Jest puts there, and
// matchers outside Jest use it in two ways:
// - jest-image-snapshot 6.5.2 reads and writes its fields: it counts its images in `_counters`
//   (through lodash `merge`, which assigns the same Map back, so the Map must be the live one),
//   reads `_updateSnapshot`, and writes the four counts back (`merge(state, { added: added + 1 })`);
// - a custom matcher calls jest-snapshot's own matchers on it, as Jest documents
//   (`toMatchSnapshot.call(this, received, hint)`), which call `match`, `fail`, and read `expand`,
//   `snapshotFormat` and `snapshotPath` (index.ts `_toMatchSnapshot`, `_toThrowErrorMatchingSnapshot`);
// - jest-circus 30.5 calls `clear(test)` on the matcher state's `snapshotState` for each test of a
//   describe block it retries (run.ts), which a project that runs circus inside a test reaches.
// The view gives every public member of Jest's state a matcher can use over Provino's state, so a
// count written or a snapshot taken through it is the one the file's report and the Snapshot
// Summary add up, and a snapshot taken through it belongs to the running test attempt, which a
// retry takes back. A circus run inside a test names its own test as the matcher state's
// `currentTestIdentity` (jest-circus 30.5.2 index.js L579); a snapshot taken under one, by
// jest-snapshot's matchers through the view or by Provino's (`withTestIdentity`), belongs to an
// attempt id the view keeps for that test object, so `clear(test)` takes it back as jest-snapshot's
// state does (build/index.js L382-L431: counts, stored snapshots, checked keys, counters), through
// the state's own `clearTest` (`realm/snapshot-state-clear-identity`, `-ci`). What it leaves out, and why, is `NOT_CARRIED` in its test. Provino's own
// snapshot matchers work on the state underneath (`@provino/snapshot/runtime`'s
// `unwrapMatcherSnapshotState`). The faster path, `null` (the state itself), is the neutral value;
// this one is loaded only by the Jest dialect.
import { matcherCallStack } from '@provino/expect'
import type {
  Matcher,
  MatcherResult,
  MatcherSet,
  SnapshotViewMatchResult,
  SnapshotViewSource,
} from '@provino/types'

/**
 * What jest-snapshot's matchers pass to `SnapshotState.match` (State.ts `SnapshotMatchOptions`).
 * @public
 */
export interface JestSnapshotMatchOptions {
  readonly testName: string
  /**
   * jest-circus's test, from the matcher's `currentTestIdentity` (jest-snapshot index.ts L294):
   * the snapshot is recorded against it, for `clear(test)` on a retry. Provino's matcher state
   * has no `currentTestIdentity` unless a circus run inside a test sets one, so jest-snapshot
   * usually passes `undefined`, and the view records the snapshot against the attempt the state
   * names (`SnapshotViewSource.currentTestId`).
   */
  readonly testIdentity?: object | undefined
  readonly received: unknown
  readonly key?: string | undefined
  readonly inlineSnapshot?: string | undefined
  readonly isInline: boolean
  /** The error made at a `.resolves`/`.rejects` call: where an inline snapshot is written. */
  readonly error?: Error | undefined
  readonly testFailing?: boolean | undefined
}

/**
 * The members of jest-snapshot's `SnapshotState` the view carries, each over the file's state.
 * `_counters`, `_updateSnapshot`, `snapshotFormat` and `snapshotPath` can't be replaced.
 * @public
 */
export interface JestSnapshotStateView {
  /** How many snapshots each test name has taken: the state's live map. */
  readonly _counters: Map<string, number>
  /** `all` (`-u`), `new`, or `none` (CI). */
  readonly _updateSnapshot: SnapshotViewSource['update']
  /** Snapshots written in this file. */
  added: number
  /** Snapshots that matched the stored ones. */
  matched: number
  /** Snapshots that failed. */
  unmatched: number
  /** Stored snapshots rewritten (`-u`). */
  updated: number
  /** Whether diffs show every line (`--expand`). */
  expand: boolean
  /** The pretty-format options the file's snapshots are serialized with. */
  readonly snapshotFormat: Readonly<Record<string, unknown>>
  /** The file's snapshot file. */
  readonly snapshotPath: string
  /**
   * Compares a value with its stored snapshot, and writes it when the update mode says to, as the
   * running test attempt's (State.ts `SnapshotReturnOptions`).
   */
  match(options: JestSnapshotMatchOptions): SnapshotViewMatchResult
  /**
   * A snapshot that couldn't be taken (its property matchers failed), as the running test
   * attempt's; returns its key.
   */
  fail(testName: string, received: unknown, key?: string, testIdentity?: object): string
  /** Marks a test's stored snapshots as checked, so they are not reported obsolete. */
  markSnapshotsAsCheckedForTest(testName: string): void
  /** How many stored snapshots no test has checked yet. */
  getUncheckedCount(): number
  /** The keys of those snapshots. */
  getUncheckedKeys(): string[]
  /**
   * Takes back what was recorded against a test object (a test named as the matcher state's
   * `currentTestIdentity`): its counts, the snapshots it wrote, the keys it checked and its
   * counters. A test nothing was recorded against takes nothing back; Provino's own retried
   * attempts are taken back by the runner. With no test it does nothing.
   */
  clear(testIdentity?: object): void
}

/** Where a view keeps the attempt id it gives a test object, for `withTestIdentity`. */
const ATTEMPT_OF_IDENTITY: unique symbol = Symbol('provino.jestSnapshotAttemptOfIdentity')

/** The id each view gives a test object starts with this, which no attempt id of the runner's has. */
const IDENTITY_ATTEMPT_PREFIX = 'jest-test-identity '

/** A value that can be a test object (jest-circus's test is a plain object). */
const isIdentity = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function'

/**
 * Builds Jest's view of a file's snapshot state (`snapshot.contextView`), once per test file.
 * @public
 */
export function jestSnapshotStateView(state: SnapshotViewSource): JestSnapshotStateView {
  // Each test object a snapshot was taken under, to the attempt id its snapshots are recorded as.
  const identities = new WeakMap<object, string>()
  let made = 0
  const attemptOf = (testIdentity: unknown): string | undefined => {
    if (!isIdentity(testIdentity)) return state.currentTestId()
    let attempt = identities.get(testIdentity)
    if (attempt === undefined) {
      made += 1
      attempt = `${IDENTITY_ATTEMPT_PREFIX}${made}`
      identities.set(testIdentity, attempt)
    }
    return attempt
  }
  const view: JestSnapshotStateView = {
    get _counters() {
      return state.liveCounters
    },
    get _updateSnapshot() {
      return state.update
    },
    get added() {
      return state.added
    },
    set added(count: number) {
      state.added = count
    },
    get matched() {
      return state.matched
    },
    set matched(count: number) {
      state.matched = count
    },
    get unmatched() {
      return state.unmatched
    },
    set unmatched(count: number) {
      state.unmatched = count
    },
    get updated() {
      return state.updated
    },
    set updated(count: number) {
      state.updated = count
    },
    get expand() {
      return state.expand
    },
    set expand(expand: boolean) {
      state.expand = expand
    },
    get snapshotFormat() {
      return state.serializeFormat
    },
    get snapshotPath() {
      return state.snapshotPath
    },
    match({ testName, testIdentity, received, key, inlineSnapshot, isInline, error, testFailing }) {
      const {
        actual,
        count,
        expected,
        key: stored,
        pass,
      } = state.match({
        testName,
        testId: attemptOf(testIdentity),
        received,
        key,
        inlineSnapshot,
        isInline,
        testFailing,
        stack: isInline ? matcherCallStack(error) : undefined,
      })
      return { actual, count, expected, key: stored, pass }
    },
    fail(testName, _received, key, testIdentity) {
      return state.fail(testName, attemptOf(testIdentity), key)
    },
    markSnapshotsAsCheckedForTest(testName) {
      state.markCheckedForTest(testName)
    },
    getUncheckedCount() {
      return state.getUncheckedCount()
    },
    getUncheckedKeys() {
      return state.getUncheckedKeys()
    },
    // jest-snapshot's `clear(testIdentity)` (build/index.js L382-L431) takes back what its state
    // recorded against that test; a test with no record returns at once (L397-L400). The form with
    // no test, jest-snapshot's reset of the file's counters, counts, inline snapshots and records
    // (L383-L395) that no Jest 30.5 caller makes, does nothing here: the state keeps its inline
    // edits and attempt records to itself, and the file's counts and snapshots are the runner's.
    clear(testIdentity) {
      if (!isIdentity(testIdentity)) return
      const attempt = identities.get(testIdentity)
      if (attempt !== undefined) state.clearTest(attempt)
    },
  }
  Object.defineProperty(view, ATTEMPT_OF_IDENTITY, { value: attemptOf })
  return view
}

/** The attempt id a view gives a test object, or `undefined` when `snapshotState` is no view. */
function attemptOfIdentity(snapshotState: unknown, testIdentity: object): string | undefined {
  if (!isIdentity(snapshotState)) return undefined
  const attemptOf: unknown = Reflect.get(snapshotState, ATTEMPT_OF_IDENTITY)
  return typeof attemptOf === 'function'
    ? (attemptOf as (identity: object) => string | undefined)(testIdentity)
    : undefined
}

/**
 * Provino's snapshot matchers, each taking its snapshot under the test object the matcher state
 * names as `currentTestIdentity` when there is one, as jest-snapshot's do: the snapshot is then
 * recorded as that test's, which the view's `clear(test)` takes back. Without one (every test
 * Provino runs) the matcher runs as it is.
 * @public
 */
export function withTestIdentity(matchers: MatcherSet): MatcherSet {
  const wrapped: Record<string, Matcher> = {}
  for (const [name, matcher] of Object.entries(matchers)) {
    wrapped[name] = function (
      this: Record<string, unknown>,
      ...args: unknown[]
    ): MatcherResult | Promise<MatcherResult> {
      const call = matcher as unknown as (
        this: unknown,
        ...args: unknown[]
      ) => MatcherResult | Promise<MatcherResult>
      const identityOf = this.currentTestIdentity
      if (typeof identityOf !== 'function') return call.apply(this, args)
      const identity: unknown = identityOf()
      const attempt = isIdentity(identity)
        ? attemptOfIdentity(this.snapshotState, identity)
        : undefined
      return call.apply(attempt === undefined ? this : { ...this, currentTestId: attempt }, args)
    } as unknown as Matcher
  }
  return wrapped
}
