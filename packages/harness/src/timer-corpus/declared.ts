// The timer corpus's declared divergences: the cases whose observation differs from the golden.
// `timer-corpus.test.ts` holds a run to this allowance, as the mock corpus does to its own.
import type { Declared } from '../mock-corpus/compare.ts'

/**
 * The cases whose observation differs from the golden, by `fixture (profile) case`. The check fails
 * on a difference not listed here, on a listed case that now matches the golden, and on a listed
 * case whose line is not the one pinned here, so an entry cannot go stale or widen. None today:
 * legacy fake timers, the last entry, are built in the Jest dialect.
 */
export const TIMER_DECLARED: Readonly<Record<string, Declared>> = {}
