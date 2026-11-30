/** What one task of a pool came to. */
export type PoolOutcome<R> =
  | { readonly status: 'done'; readonly value: R }
  | { readonly status: 'failed'; readonly error: unknown }
  | { readonly status: 'skipped' }

/**
 * Runs `task` on each item, at most `limit` at once. The first failure stops the pool from
 * starting anything new; the tasks already running are waited for, so their cleanup happens
 * before this returns. Outcomes are in item order whatever order the tasks finish in;
 * `onSettled` hears each one as it ends.
 */
export async function runPool<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
  onSettled: (index: number, outcome: PoolOutcome<R>) => void = () => undefined,
): Promise<PoolOutcome<R>[]> {
  const outcomes: PoolOutcome<R>[] = items.map(() => ({ status: 'skipped' }))
  let next = 0
  let stopped = false
  const lane = async (): Promise<void> => {
    while (!stopped && next < items.length) {
      const index = next++
      let outcome: PoolOutcome<R>
      try {
        outcome = { status: 'done', value: await task(items[index] as T, index) }
      } catch (error) {
        stopped = true
        outcome = { status: 'failed', error }
      }
      outcomes[index] = outcome
      onSettled(index, outcome)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane))
  return outcomes
}

/** One thing to record: the work, and whether it must run alone. */
export interface Recording<T> {
  readonly item: T
  readonly serial: boolean
}

/** What `runRecordings` did: the first failure in item order, if any, and how many ran alone. */
export interface RecordingsResult {
  readonly error?: { readonly error: unknown }
  readonly serial: number
  readonly pooled: number
}

/**
 * Runs every recording and reports each result in item order, as soon as it and every one before
 * it have ended. With `concurrency` 1 they run one at a time in item order. Otherwise the serial
 * ones run first and alone, then the rest `concurrency` at a time. After a failure nothing new
 * starts, in-flight work is waited for, and the results that finished are still reported (in
 * order, skipping what never ran).
 */
export async function runRecordings<T, R>(
  recordings: readonly Recording<T>[],
  concurrency: number,
  task: (item: T) => Promise<R>,
  report: (result: R) => void,
): Promise<RecordingsResult> {
  const serialCount = recordings.filter((recording) => recording.serial).length
  const counts = { serial: serialCount, pooled: recordings.length - serialCount }
  const settled: PoolOutcome<R>[] = recordings.map(() => ({ status: 'skipped' }))
  const finished: boolean[] = recordings.map(() => false)
  let flushed = 0
  const flush = (): void => {
    while (flushed < recordings.length && finished[flushed] === true) {
      const outcome = settled[flushed]
      if (outcome?.status === 'done') report(outcome.value)
      flushed++
    }
  }
  const phase = async (indexes: readonly number[], limit: number): Promise<boolean> => {
    const outcomes = await runPool(
      indexes,
      limit,
      (index) => task((recordings[index] as Recording<T>).item),
      (at, outcome) => {
        const index = indexes[at] as number
        settled[index] = outcome
        finished[index] = true
        flush()
      },
    )
    return outcomes.every((outcome) => outcome.status !== 'failed')
  }
  const all = recordings.map((_, index) => index)
  let ok: boolean
  if (concurrency <= 1) {
    ok = await phase(all, 1)
  } else {
    ok = await phase(
      all.filter((index) => recordings[index]?.serial === true),
      1,
    )
    if (ok)
      ok = await phase(
        all.filter((index) => recordings[index]?.serial !== true),
        concurrency,
      )
  }
  // What never started or ended after a failure leaves gaps; report what finished, in order.
  for (let index = flushed; index < recordings.length; index++) {
    const outcome = settled[index]
    if (outcome?.status === 'done') report(outcome.value)
  }
  const failure = settled.find((outcome) => outcome.status === 'failed')
  return failure?.status === 'failed' ? { ...counts, error: { error: failure.error } } : counts
}
