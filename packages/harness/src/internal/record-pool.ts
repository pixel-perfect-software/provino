import { performance } from 'node:perf_hooks'

/** One thing to record: the work, and whether it must run alone. */
export interface Recording<T> {
  readonly item: T
  readonly serial: boolean
}

type Slot<R> =
  | { readonly state: 'pending' }
  | { readonly state: 'done'; readonly value: R }
  | { readonly state: 'failed'; readonly error: unknown }

/**
 * Runs every recording and reports each result in recording order, as soon as it and every one
 * before it have ended. With `concurrency` 1 they run one at a time in order. Otherwise the serial
 * ones run first and alone, then the rest `concurrency` at a time; `onPhase` hears how long each
 * non-empty phase took. After the first failure nothing new starts and the work in flight is
 * waited for (so its cleanup has happened); what finished is still reported in order, then the
 * first failure in recording order is thrown.
 */
export async function runRecordings<T, R>(
  recordings: readonly Recording<T>[],
  concurrency: number,
  task: (item: T) => Promise<R>,
  report: (result: R) => void,
  onPhase: (phase: 'serial' | 'pooled', ms: number) => void = () => undefined,
): Promise<void> {
  const slots: Slot<R>[] = recordings.map(() => ({ state: 'pending' }))
  let reported = 0
  let stopped = false
  const flush = (): void => {
    for (let slot = slots[reported]; slot !== undefined && slot.state !== 'pending'; ) {
      if (slot.state === 'done') report(slot.value)
      slot = slots[++reported]
    }
  }
  const phase = async (
    name: 'serial' | 'pooled',
    indexes: readonly number[],
    limit: number,
  ): Promise<void> => {
    if (indexes.length === 0) return
    const started = performance.now()
    let next = 0
    const lane = async (): Promise<void> => {
      while (!stopped && next < indexes.length) {
        const index = indexes[next++] as number
        try {
          slots[index] = {
            state: 'done',
            value: await task((recordings[index] as Recording<T>).item),
          }
        } catch (error) {
          stopped = true
          slots[index] = { state: 'failed', error }
        }
        flush()
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, indexes.length) }, lane))
    onPhase(name, performance.now() - started)
  }

  const all = recordings.map((_, index) => index)
  const alone = concurrency > 1 ? all.filter((index) => recordings[index]?.serial === true) : []
  await phase('serial', alone, 1)
  await phase(
    'pooled',
    concurrency > 1 ? all.filter((index) => recordings[index]?.serial !== true) : all,
    Math.max(1, concurrency),
  )
  // Work that never started leaves a gap that stops `flush`: report what finished, in order.
  for (const slot of slots.slice(reported)) if (slot.state === 'done') report(slot.value)
  const failure = slots.find((slot) => slot.state === 'failed')
  if (failure?.state === 'failed') throw failure.error
}
