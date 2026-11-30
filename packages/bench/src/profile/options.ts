import type { PoolKind } from '@provino/types'
import { PROVINO_RUNNERS } from '../suites.ts'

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
 * The worker pools `profile` can ask for: every pool but `inline`, which has no worker profile.
 * @public
 */
export const PROFILE_POOLS: readonly ProfilePool[] = ['forks', 'threads']

/**
 * One of them.
 * @public
 */
export type ProfilePool = Exclude<PoolKind, 'inline'>
