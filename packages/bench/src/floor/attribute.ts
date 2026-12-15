// Turns a floor run's events and its report's file windows into one reading's numbers. Pure.
import type { BenchFloorReading } from '@provino/types'
import type { FloorEvent } from './probe.ts'

/**
 * One test file's window in the run: when it started and ended, in epoch milliseconds, from the
 * run's own JSON report.
 * @internal
 */
export interface FileWindow {
  /** Relative to the subject's working directory. */
  readonly file: string
  readonly start: number
  readonly end: number
}

/**
 * The numbers of a reading that come from the events, not from the run's identity.
 * @internal
 */
export type FloorNumbers = Pick<
  BenchFloorReading,
  | 'files'
  | 'floorMs'
  | 'criticalPathMs'
  | 'criticalPathFile'
  | 'workMs'
  | 'timersMs'
  | 'childrenMs'
  | 'droppedEvents'
>

type Span = readonly [start: number, end: number]

// The length of the union of spans.
function unionMs(spans: readonly Span[]): number {
  const sorted = [...spans].sort((a, b) => a[0] - b[0])
  let total = 0
  let reach = Number.NEGATIVE_INFINITY
  for (const [start, end] of sorted) {
    const from = Math.max(start, reach)
    if (end > from) total += end - from
    reach = Math.max(reach, end)
  }
  return total
}

/**
 * The floor of a run run in band: an event belongs to the file window that holds its origin (when
 * it was first scheduled or spawned) and is clipped to that window only, so a timer a file leaked
 * and that fires during a later file counts for neither beyond its own file's window. A file's wait
 * is the union of its clipped timers and children (so it is at most that file's own wall), and the
 * suite's floor is the larger of the longest file and the sum of all files over `slots`. Both are
 * lower bounds on the suite's wall with up to `slots` workers. An event with nothing left inside
 * its origin window is counted in `droppedEvents` and used nowhere.
 * @internal
 */
export function attributeFloor(
  events: readonly FloorEvent[],
  windows: readonly FileWindow[],
  slots: number,
): FloorNumbers {
  const used = new Set<FloorEvent>()
  let workMs = 0
  let timersMs = 0
  let childrenMs = 0
  let criticalPathMs = 0
  let criticalPathFile: string | undefined
  for (const window of windows) {
    const timers: Span[] = []
    const children: Span[] = []
    for (const event of events) {
      if (event.origin < window.start || event.origin >= window.end) continue
      const start = Math.max(event.start, window.start)
      const end = Math.min(event.end, window.end)
      if (end <= start) continue
      used.add(event)
      ;(event.kind === 'timer' ? timers : children).push([start, end])
    }
    const fileMs = unionMs([...timers, ...children])
    workMs += fileMs
    timersMs += unionMs(timers)
    childrenMs += unionMs(children)
    if (fileMs > criticalPathMs) {
      criticalPathMs = fileMs
      criticalPathFile = window.file
    }
  }
  return {
    files: windows.length,
    floorMs: Math.max(criticalPathMs, workMs / Math.max(1, slots)),
    criticalPathMs,
    ...(criticalPathFile === undefined ? {} : { criticalPathFile }),
    workMs,
    timersMs,
    childrenMs,
    droppedEvents: events.filter((event) => !used.has(event) && event.end >= event.start).length,
  }
}
