// The guard behind `linkWindowRoots`: on a real window of each installed jsdom major, walk every
// name of the window and check that only the two roots it links (`EventTarget`, `DOMException`)
// end in the window's own built-ins. A jsdom that adds a root fails here, loudly.
import { linkWindowRoots } from '@provino/env-shared'
import * as jsdom30 from 'jsdom'
import * as jsdom26 from 'jsdom-26'
import * as jsdom31 from 'jsdom-31'
import { describe, expect, it } from 'provino'
import { skipReason } from './jsdom-versions.ts'

const versions: readonly (readonly [string, typeof jsdom30])[] = [
  ['jsdom 26.1.0', jsdom26 as unknown as typeof jsdom30],
  ['jsdom 30.x', jsdom30],
  ['jsdom 31.0.1', jsdom31 as unknown as typeof jsdom30],
]

/** Whether `prototype`'s chain reaches `root`. */
function reaches(prototype: object, root: object): boolean {
  for (let at: object | null = prototype; at !== null; at = Object.getPrototypeOf(at)) {
    if (at === root) return true
  }
  return false
}

for (const [name, jsdom] of versions) {
  const skip = name.includes('31') ? skipReason('jsdom-31') : undefined
  const group = skip === undefined ? describe : describe.skip
  group(skip === undefined ? name : `${name} (skipped: ${skip})`, () => {
    it('ends only EventTarget and DOMException in the window built-ins, and links both', () => {
      const win = new jsdom.JSDOM('<!DOCTYPE html>', { runScripts: 'dangerously' }).window
      try {
        const own = win as unknown as { Object: ObjectConstructor; Error: ErrorConstructor }
        const windowObject = own.Object.prototype
        const windowError = own.Error.prototype
        const ends: string[] = []
        for (const key of Object.getOwnPropertyNames(win)) {
          const descriptor = Object.getOwnPropertyDescriptor(win, key)
          const member: unknown =
            descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined
          if (typeof member !== 'function') continue
          // The window's own built-ins (Object, Error, Array, TypeError) are its realm's.
          if (reaches(Object.getPrototypeOf(member), Object.getPrototypeOf(own.Object))) continue
          const prototype: unknown = Object.getOwnPropertyDescriptor(member, 'prototype')?.value
          if (typeof prototype !== 'object' || prototype === null) continue
          if (reaches(prototype, windowObject) || reaches(prototype, windowError)) ends.push(key)
        }
        // Every class descending from EventTarget ends in its root, so only that root is named here.
        const roots = ends.filter((key) => {
          const prototype = (win as unknown as Record<string, { prototype: object }>)[key]
            ?.prototype
          const parent = prototype === undefined ? null : Object.getPrototypeOf(prototype)
          return parent === windowObject || parent === windowError
        })
        expect(roots.sort()).toEqual(['DOMException', 'EventTarget'])
        expect([...linkWindowRoots(globalThis, win)].sort()).toEqual([
          'DOMException',
          'EventTarget',
        ])
        for (const key of ends) {
          const prototype = (win as unknown as Record<string, { prototype: object }>)[key]
            ?.prototype
          expect(prototype === undefined || !reaches(prototype, windowObject)).toBe(true)
        }
      } finally {
        win.close()
      }
    })
  })
}
