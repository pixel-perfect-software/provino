import { R6_SUITES } from '../kill-check.ts'
import { BENCH_POOLS, type BenchPool, PROVINO_RUNNERS } from '../suites.ts'

/**
 * The corpus subjects `profile` takes: the kill-check's corpus suites, each named by its corpus
 * repository id.
 * @public
 */
export const CORPUS_PROFILE_SUBJECTS: readonly string[] = R6_SUITES.filter(
  (suite) => suite.source === 'corpus',
).map((suite) => suite.name)

/**
 * The runners a corpus subject is profiled under: `provino jest` from the packed build, or the
 * repository's own Jest.
 * @public
 */
export const CORPUS_PROFILE_RUNNERS = ['provino', 'jest'] as const

/**
 * One of them.
 * @public
 */
export type CorpusProfileRunner = (typeof CORPUS_PROFILE_RUNNERS)[number]

/**
 * The runners `profile` takes: the Provino runners, and Jest (summarized by package only).
 * @public
 */
export const PROFILE_RUNNERS: readonly [...typeof PROVINO_RUNNERS, 'jest'] = [
  ...PROVINO_RUNNERS,
  'jest',
]

/**
 * One of them.
 * @public
 */
export type ProfileRunner = (typeof PROFILE_RUNNERS)[number]

/**
 * Whether the runner's caches are filled first (`warm`) or deleted (`cold`).
 * @public
 */
export const PROFILE_CACHES = ['warm', 'cold'] as const

/**
 * One of them.
 * @public
 */
export type ProfileCache = (typeof PROFILE_CACHES)[number]

/**
 * One of them.
 * @public
 */
export type ProfilePool = BenchPool
