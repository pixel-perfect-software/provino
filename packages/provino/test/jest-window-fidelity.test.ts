// What a Jest window file (jest-environment-jsdom through the Jest adapter) sees where the window is
// populated onto the worker's global and Jest's test runs inside the window itself: `window.event`
// read again through a descriptor put back after an assignment, a UI event with the window as its
// `view`, and the window's own `AbortController` and `AbortSignal`, which Node's own `Request` does not
// read. Each fixture is held to the
// run Jest 30.5.2 recorded for it, through `provino jest` with one worker.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, it } from 'provino'
import { assertMatchesGolden, linkEnvironments, provinoOn, WORK } from './recorded-run.ts'

/** The titles of every test in a results file, in order: each title holds what the test saw. */
const titles = (capture: unknown): unknown =>
  (capture as { testResults: { assertionResults: { title: string }[] }[] }).testResults.flatMap(
    (file) => file.assertionResults.map((test) => test.title),
  )

/** Where the projects go: a directory of this file's own under `.work/`, with the environments. */
const PARENT = join(WORK, 'jest-window-fidelity')

beforeAll(() => linkEnvironments(PARENT))
afterAll(async () => {
  await rm(PARENT, { recursive: true, force: true })
})

describe("a Jest window file's global, against Jest 30.5.2", () => {
  it('env/jsdom-window-event-restore: putting back the descriptor saved before an assignment reads the live event again', async () => {
    const id = 'env/jsdom-window-event-restore'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it('env/jsdom-event-view: a UI event takes the window as its view', async () => {
    const id = 'env/jsdom-event-view'
    const same = [
      'a UIEvent takes the window as its view: object',
      'a MouseEvent takes the window as its view: object',
      'a KeyboardEvent takes the window as its view: object',
      'a FocusEvent takes the window as its view: object',
      'a MouseEvent with the window as its view dispatches: true',
      'a UIEvent refuses a view that is not a window: throws TypeError',
    ]
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }), {
      declared: {
        'json:.harness-out/jest.json': {
          golden: [
            ...same,
            "a UIEvent's view reads as the window: true",
            'document.defaultView is the window: true',
            'Object.prototype.toString of the window: [object Window]',
            'the window is an instance of Window: true',
            'the window is an instance of EventTarget: true',
          ],
          provino: [
            ...same,
            "a UIEvent's view reads as the window: false",
            'document.defaultView is the window: true',
            'Object.prototype.toString of the window: [object Window]',
            'the window is an instance of Window: false',
            'the window is an instance of EventTarget: false',
          ],
          reason:
            "the window is populated onto the worker's global, which is no jsdom Window: jsdom hands back its own window as an event's view, and the global's prototype chain is Node's, and its tag is the window's only as an own property",
          view: titles,
        },
      },
    })
  })

  it("env/jsdom-abort-signal: the window's AbortController and AbortSignal, so a signal with a listener equals a fresh one", async () => {
    const id = 'env/jsdom-abort-signal'
    const head = [
      'a signal with a listener equals a fresh signal',
      'an aborted signal does not equal a fresh one',
      "a fresh signal's enumerable symbol keys: 0",
      'a signal is an instance of the global AbortSignal: true',
      "a signal is an instance of the window's EventTarget: true",
      'AbortSignal.abort() is an instance of the global AbortSignal: true',
      'typeof AbortSignal.timeout is function',
    ]
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }), {
      declared: {
        'json:.harness-out/jest.json': {
          golden: [
            ...head,
            "URL is node:url's: false",
            "URLSearchParams is node:url's: false",
            'typeof Headers is function',
          ],
          provino: [
            ...head,
            "URL is node:url's: true",
            "URLSearchParams is node:url's: true",
            'typeof Headers is function',
          ],
          reason:
            "the window's URL and URLSearchParams are not copied over Node's yet: no test has needed them",
          view: titles,
        },
      },
    })
  })

  it("env/jsdom-node-fetch-abort-signal: Node's Request makes Node's signal while the test's AbortController is the window's", async () => {
    const id = 'env/jsdom-node-fetch-abort-signal'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }))
  })

  it("env/jsdom-global-identity: the global reads as the window (constructor, tag, pretty-format's name)", async () => {
    const id = 'env/jsdom-global-identity'
    const same = [
      'globalThis.constructor.name: Window',
      'Object.prototype.toString of the global: [object Window]',
      "the global's Symbol.toStringTag: Window",
      "the global's constructor is the window's: true",
      "the global's constructor is Window: true",
      'pretty-format of the window in a failed toBe: Received: [Window]',
    ]
    const tail = [
      "the global's constructor key is not enumerable: true",
      'a prototype property still reads through the global: function',
      "an assignment to the global's constructor is kept: 1",
    ]
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }), {
      declared: {
        'json:.harness-out/jest.json': {
          golden: [
            ...same,
            'the global is an instance of Window: true',
            'the global is an instance of EventTarget: true',
            'own constructor on the global: none',
            'own Symbol.toStringTag on the global: none',
            ...tail,
          ],
          provino: [
            ...same,
            'the global is an instance of Window: false',
            'the global is an instance of EventTarget: false',
            'own constructor on the global: data configurable writable',
            'own Symbol.toStringTag on the global: data configurable',
            ...tail,
          ],
          reason:
            "the window's identity is given to the worker's global as two own properties, not by swapping the global's prototype (Node's own globals hang off it, D274): the global is no instance of Window or EventTarget, and the two properties are own where Jest's are inherited",
          view: titles,
        },
      },
    })
  })

  it("env/node-global-identity: a node file's global keeps Node's constructor and tag", async () => {
    const id = 'env/node-global-identity'
    assertMatchesGolden(id, await provinoOn(id, { parent: PARENT }), {
      declared: {
        'json:.harness-out/jest.json': {
          golden: [
            'globalThis.constructor.name: Object',
            'Object.prototype.toString of the global: [object Object]',
            "the global's Symbol.toStringTag: undefined",
            'own constructor on the global: false',
            'own Symbol.toStringTag on the global: false',
          ],
          provino: [
            'globalThis.constructor.name: Object',
            'Object.prototype.toString of the global: [object global]',
            "the global's Symbol.toStringTag: global",
            'own constructor on the global: false',
            'own Symbol.toStringTag on the global: true',
          ],
          reason:
            "a node file runs on the worker's own global, which Node tags `global`; Jest's node environment runs in a vm context whose global has no tag. Not a window's identity: this test holds that a node file's global is not given one",
          view: titles,
        },
      },
    })
  })
})
