import type {
  BenchExpectedExit,
  BenchFloor,
  BenchFloorReading,
  BenchLabel,
  BenchRecord,
  BenchResult,
  BenchTuning,
  HarnessEvent,
  IsolationMode,
  IsolationTier,
  NormalizedRun,
  NormalizedTest,
  RunRef,
  RuntimeEvent,
  SchemaVersion,
  SkipReason,
  TestStatus,
  WallStats,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

// The result model (Track 12 §Types).
expectTypeOf<TestStatus>().toEqualTypeOf<'passed' | 'failed' | 'skipped' | 'todo' | 'notRun'>()
expectTypeOf<NormalizedTest['id']['path']>().toEqualTypeOf<readonly string[]>()
expectTypeOf<NormalizedRun['schemaVersion']>().toEqualTypeOf<SchemaVersion>()
expectTypeOf<SchemaVersion>().toEqualTypeOf<1>()

// Optional fields reject explicit undefined under exactOptionalPropertyTypes (TS2375).
// @ts-expect-error passingAssertions is optional, not undefined
const bad: NormalizedTest = {
  id: { file: 'a', path: ['x'], dupIndex: 0 },
  status: 'passed',
  errors: [],
  passingAssertions: undefined,
}
void bad

// @ts-expect-error 'pending' is a runner word; the model says 'notRun'
const pending: TestStatus = 'pending'
void pending

// Bench records carry a label, and only these three (.claude/rules/benchmarks.md).
expectTypeOf<BenchRecord['label']>().toEqualTypeOf<BenchLabel>()
expectTypeOf<BenchLabel>().toEqualTypeOf<'local' | 'desktop' | 'pinned'>()
// @ts-expect-error 'ci' is not a bench label
const ci: BenchLabel = 'ci'
void ci

// A record's tuning is optional (read on Linux only), and turbo and SMT are closed sets, so a
// value the kernel doesn't give can't be mistaken for "off".
expectTypeOf<BenchRecord['machine']['tuning']>().toEqualTypeOf<BenchTuning | undefined>()
expectTypeOf<BenchTuning['turbo']>().toEqualTypeOf<'off' | 'on' | 'unknown'>()
expectTypeOf<BenchTuning['smt']>().toEqualTypeOf<'off' | 'on' | 'unsupported' | 'unknown'>()

// The exit a result's runs were held to besides 0 is typed on the result, not a runner version.
expectTypeOf<BenchResult['expectedExit']>().toEqualTypeOf<BenchExpectedExit | undefined>()
expectTypeOf<BenchExpectedExit['tests']>().toEqualTypeOf<{
  readonly total: number
  readonly failed: number
}>()
// @ts-expect-error an expected exit needs the stored run's test counts, not only its code
const codeOnly: BenchExpectedExit = { exitCode: 1 }
void codeOnly
// @ts-expect-error turbo is off, on or unknown
const turbo: BenchTuning['turbo'] = 'disabled'
void turbo

// A record may carry each corpus suite's floor; a record without one is still a record.
expectTypeOf<BenchRecord['floors']>().toEqualTypeOf<readonly BenchFloor[] | undefined>()
expectTypeOf<BenchFloor['readings']>().toEqualTypeOf<readonly BenchFloorReading[]>()
expectTypeOf<BenchFloor['method']>().toEqualTypeOf<'real-timers-and-children-in-band'>()
// @ts-expect-error the method is one named literal
const otherMethod: BenchFloor['method'] = 'wall'
void otherMethod
// @ts-expect-error a reading needs its floor in milliseconds
const noFloorMs: BenchFloorReading = {
  runner: 'jest',
  version: '30.5.2',
  isolation: 'runner-default',
  ok: true,
  files: 1,
  criticalPathMs: 1,
  workMs: 1,
  timersMs: 1,
  childrenMs: 0,
  droppedEvents: 0,
}
void noFloorMs

// Isolation reuses Provino's tiers.
expectTypeOf<IsolationMode>().toEqualTypeOf<IsolationTier | 'runner-default'>()
expectTypeOf<WallStats['samplesMs']>().toEqualTypeOf<readonly number[]>()

// A run ref says whether the working tree was dirty when the bench started, so a record can never
// claim a commit it did not measure. The field is required, boolean and read-only.
expectTypeOf<RunRef['dirty']>().toEqualTypeOf<boolean>()
expectTypeOf<BenchRecord['ref']>().toEqualTypeOf<RunRef>()
// @ts-expect-error a run ref must say whether the tree was dirty
const undeclared: RunRef = { sha: 'a', date: '2026-11-02T00:00:00.000Z' }
void undeclared
declare const ref: RunRef
// @ts-expect-error a run ref is read-only
ref.dirty = true

// Track 12's harness events are a subset of the one RuntimeEvent union, with the fields the
// normalized-json reporter needs (build-plan §6 "One event model").
expectTypeOf<HarnessEvent>().toExtend<RuntimeEvent>()
type HarnessOf<T extends HarnessEvent['type']> = Extract<HarnessEvent, { type: T }>
expectTypeOf<HarnessOf<'hook-start'>['ordinal']>().toEqualTypeOf<number>()
expectTypeOf<HarnessOf<'hook-end'>['error']>().not.toBeAny()
expectTypeOf<HarnessOf<'test-end'>['result']['passingAssertions']>().toEqualTypeOf<number>()
expectTypeOf<HarnessOf<'test-end'>['result']['skipReason']>().toEqualTypeOf<
  SkipReason | undefined
>()
expectTypeOf<NormalizedTest['skipReason']>().toEqualTypeOf<SkipReason | undefined>()
