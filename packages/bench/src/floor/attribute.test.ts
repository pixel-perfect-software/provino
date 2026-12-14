import { describe, expect, it } from 'provino'
import { attributeFloor } from './attribute.ts'
import type { FloorEvent } from './probe.ts'

const timer = (start: number, end: number): FloorEvent => ({ kind: 'timer', start, end })
const child = (start: number, end: number): FloorEvent => ({ kind: 'child', start, end })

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
      [timer(-50, 1000)],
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
