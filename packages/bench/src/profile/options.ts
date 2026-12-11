import { BENCH_POOLS, type BenchPool, PROVINO_RUNNERS } from '../suites.ts'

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
