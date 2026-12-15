import { describe, expect, it } from 'provino'
import { attributeFloor } from './attribute.ts'
import type { FloorEvent } from './probe.ts'

// An event scheduled where it starts, unless a test says where it was scheduled.
const timer = (start: number, end: number, origin = start): FloorEvent => ({
  kind: 'timer',
  origin,
  start,
  end,
})
const child = (start: number, end: number): FloorEvent => ({
  kind: 'child',
  origin: start,
  start,
  end,
})

describe('attributeFloor', () => {
  it("takes the union of a file's timers and children, so overlap counts once", () => {
    const reading = attributeFloor(
      [timer(0, 100), child(50, 150), timer(400, 450)],
      [{ file: 'a.test.ts', start: 0, end: 500 }],
      4,
    )
    expect(reading.workMs).toBe(200)
    expect(reading.timersMs).toBe(150)
    expect(reading.childrenMs).toBe(100)
    expect(reading.criticalPathMs).toBe(200)
    expect(reading.criticalPathFile).toBe('a.test.ts')
  })

  it("clips events to the window and never exceeds a file's own wall", () => {
    const reading = attributeFloor(
      [timer(-50, 1000, 0)],
      [{ file: 'a.test.ts', start: 0, end: 300 }],
      1,
    )
    expect(reading.workMs).toBe(300)
    expect(reading.floorMs).toBe(300)
  })

  it('counts events outside every window as dropped and uses none of them', () => {
    const reading = attributeFloor(
      [timer(0, 10), timer(900, 950), child(2000, 2100)],
      [{ file: 'a.test.ts', start: 0, end: 100 }],
      4,
    )
    expect(reading.droppedEvents).toBe(2)
    expect(reading.workMs).toBe(10)
  })

  it('takes the larger of the longest file and the work over the slots', () => {
    const windows = [
      { file: 'a.test.ts', start: 0, end: 100 },
      { file: 'b.test.ts', start: 100, end: 200 },
      { file: 'c.test.ts', start: 200, end: 300 },
      { file: 'd.test.ts', start: 300, end: 400 },
    ]
    const events = [timer(0, 80), timer(100, 160), timer(200, 260), timer(300, 360)]
    const wide = attributeFloor(events, windows, 2)
    expect(wide.criticalPathMs).toBe(80)
    expect(wide.workMs).toBe(260)
    expect(wide.floorMs).toBe(130)
    const narrow = attributeFloor(events, windows, 8)
    expect(narrow.floorMs).toBe(80)
    expect(narrow.criticalPathFile).toBe('a.test.ts')
  })

  it('does not count a timer that leaked from an earlier file against the file it fires in', () => {
    // File a schedules setInterval(fn, 100) at 50 and returns; it fires at 150, 250 and 350 while b runs.
    const leaked = [timer(50, 150, 50), timer(150, 250, 50), timer(250, 350, 50)]
    const windows = [
      { file: 'a.test.ts', start: 0, end: 100 },
      { file: 'b.test.ts', start: 100, end: 2100 },
    ]
    const reading = attributeFloor(leaked, windows, 1)
    // Only the wait inside a's own window, up to its end; b gets nothing from the interval.
    expect(reading.workMs).toBe(50)
    expect(reading.criticalPathFile).toBe('a.test.ts')
    expect(reading.droppedEvents).toBe(2)
    expect(attributeFloor(leaked.slice(1), windows, 1)).toMatchObject({
      floorMs: 0,
      workMs: 0,
      droppedEvents: 2,
    })
  })

  it('reads a file with no events, and a run with no files, as no wait', () => {
    const none = attributeFloor([], [{ file: 'a.test.ts', start: 0, end: 10 }], 4)
    expect(none).toEqual({
      files: 1,
      floorMs: 0,
      criticalPathMs: 0,
      workMs: 0,
      timersMs: 0,
      childrenMs: 0,
      droppedEvents: 0,
    })
    expect(attributeFloor([timer(0, 5)], [], 4).droppedEvents).toBe(1)
  })
})
