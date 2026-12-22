// `linkWindowToJSON` on a real window of each jsdom of the peer range. jsdom 31 builds the result
// of `DOMRectReadOnly.prototype.toJSON()` and `Performance.prototype.toJSON()` in the window's
// realm (26 to 30: the worker's), so in a test running in the worker it is no `Object` and
// `toStrictEqual` against a literal fails. Under `windowIntrinsics: 'worker'` the environment wraps
// each such method; under `'window'` (the Vitest dialect) nothing is wrapped.
import { linkWindowToJSON } from '@provino/env-shared'
import * as jsdom30 from 'jsdom'
import * as jsdom26 from 'jsdom-26'
import * as jsdom31 from 'jsdom-31'
import { describe, expect, it } from 'provino'
import { skipReason } from './jsdom-versions.ts'
import { createDom, type JsdomModule } from './window.ts'

const versions: readonly (readonly [string, JsdomModule, string | undefined])[] = [
  ['jsdom 26.1.0', jsdom26 as unknown as JsdomModule, undefined],
  ['jsdom 30.x', jsdom30 as unknown as JsdomModule, undefined],
  ['jsdom 31.3.0', jsdom31 as unknown as JsdomModule, skipReason('jsdom-31')],
]

type Window = ReturnType<typeof createDom>['window']
type WithBuiltins = Window & { Object: ObjectConstructor }

const methods: readonly (readonly [string, (win: Window) => unknown, object])[] = [
  [
    'DOMRect.toJSON',
    (win) => new win.DOMRect(0, 0, 1, 1).toJSON(),
    { x: 0, y: 0, width: 1, height: 1, top: 0, right: 1, bottom: 1, left: 0 },
  ],
  [
    'DOMRectReadOnly.toJSON',
    (win) => new win.DOMRectReadOnly(2, 3, 4, 5).toJSON(),
    { x: 2, y: 3, width: 4, height: 5, top: 3, right: 6, bottom: 8, left: 2 },
  ],
]

for (const [name, jsdom, skip] of versions) {
  const group = skip === undefined ? describe : describe.skip
  group(skip === undefined ? name : `${name} (skipped: ${skip})`, () => {
    function windowOf(): Window {
      return createDom(jsdom, {}, console).window
    }

    for (const [label, call, literal] of methods) {
      it(`${label} is an Object of the worker's realm once linked`, () => {
        const win = windowOf()
        try {
          // jsdom has the other geometry interfaces from 31.1.
          const geometry = name.includes('31')
            ? ['DOMMatrixReadOnly', 'DOMPointReadOnly', 'DOMQuad']
            : []
          expect([...linkWindowToJSON(globalThis, win)].sort()).toEqual([
            ...geometry,
            'DOMRectReadOnly',
            'Performance',
            'URL',
          ])
          const result = call(win)
          expect(result instanceof Object).toBe(true)
          expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
          expect(result).toStrictEqual(literal)
        } finally {
          win.close()
        }
      })
    }

    it("performance.toJSON is an Object of the worker's realm once linked", () => {
      const win = windowOf()
      try {
        linkWindowToJSON(globalThis, win)
        const result = win.performance.toJSON() as { timeOrigin: number }
        expect(Object.getPrototypeOf(result)).toBe(Object.prototype)
        expect(Object.keys(result)).toEqual(['timeOrigin'])
        expect(typeof result.timeOrigin).toBe('number')
        expect(result).toStrictEqual({ timeOrigin: win.performance.timeOrigin })
      } finally {
        win.close()
      }
    })

    it('is idempotent, and leaves the methods of other interfaces alone', () => {
      const win = windowOf()
      try {
        linkWindowToJSON(globalThis, win)
        const first = win.DOMRectReadOnly.prototype.toJSON
        expect(linkWindowToJSON(globalThis, win)).toEqual([])
        expect(win.DOMRectReadOnly.prototype.toJSON).toBe(first)
        expect(win.DOMRect.prototype.toJSON).toBe(first)
        expect(new win.URL('http://a.test/').toJSON()).toBe('http://a.test/')
      } finally {
        win.close()
      }
    })

    it("without the call (windowIntrinsics 'window') the method is jsdom's own", () => {
      const win = windowOf()
      try {
        const own = (win as WithBuiltins).Object.prototype
        const proto = Object.getPrototypeOf(new win.DOMRect(0, 0, 1, 1).toJSON())
        // 26 to 30 build it in the worker's realm; 31 in the window's, which Vitest's tests share.
        expect(proto === Object.prototype || proto === own).toBe(true)
        expect(win.DOMRectReadOnly.prototype.toJSON.name).toBe('toJSON')
      } finally {
        win.close()
      }
    })
  })
}
