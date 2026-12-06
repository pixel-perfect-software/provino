// NN2 for the native snapshot slice (B28, D211): `nativeSnapshotPolicy` claims Jest 30.5's `.snap`
// format, so its format keys must be `jestPolicy.snapshot`'s, whose values the Jest corpus holds
// to real Jest. The key function and its inverse stay the neutral policy's (D264): Jest 30 escapes a
// line break in a test's name in its keys, a native `.snap` doesn't, and for every other name the
// two give the same key. The snapshot corpus's `native` profile holds the bytes end to end.
import assert from 'node:assert/strict'
import { jestPolicy } from '@provino/dialect-jest/internal/dialect'
import { jestSnapshotKey, jestSnapshotKeyToTestName } from '@provino/dialect-jest/internal/runtime'
import { moduleRef, nativeSnapshotPolicy, neutralPolicy, resolvePolicy } from '@provino/policy'
import { snapshotKey, snapshotKeyToTestName } from '@provino/policy/behaviours'
import type { SnapshotPrinterFactory } from '@provino/types'
import { describe, test } from 'provino'

const printer = moduleRef<SnapshotPrinterFactory>(
  'file:///native/printer.mjs',
  'nativeSnapshotPrinter',
)
const native = nativeSnapshotPolicy({ printer })
const jest = jestPolicy.snapshot

describe('nativeSnapshotPolicy against jestPolicy.snapshot', () => {
  test("the header, the joins and the pretty-format options are Jest's", () => {
    assert.ok(jest !== undefined)
    assert.equal(native.header, jest.header)
    assert.equal(native.keyJoin, jest.keyJoin)
    assert.equal(native.hintJoin, jest.hintJoin)
    assert.deepEqual(native.format, jest.format)
  })

  test('a native project keeps the neutral key function and its inverse', () => {
    const resolvedNative = resolvePolicy({ snapshot: native }).snapshot
    assert.deepEqual(resolvedNative.key, neutralPolicy.snapshot.key)
    assert.deepEqual(resolvedNative.keyToTestName, neutralPolicy.snapshot.keyToTestName)
  })

  test("the native key is Jest's for a name with no line break, and keeps a break as it is", () => {
    for (const name of ['adds', 'block inside: hint', 'a backslash \\n stays', 'tab\tand `tick`']) {
      assert.equal(snapshotKey(name, 2), jestSnapshotKey(name, 2), name)
      assert.equal(snapshotKeyToTestName(snapshotKey(name, 2)), name)
    }
    for (const name of ['line one\nline two', 'windows\r\nline', 'old mac\rline']) {
      assert.notEqual(snapshotKey(name, 1), jestSnapshotKey(name, 1), JSON.stringify(name))
      assert.equal(snapshotKeyToTestName(snapshotKey(name, 1)), name)
      assert.equal(jestSnapshotKeyToTestName(jestSnapshotKey(name, 1)), name)
    }
  })

  test('the snapshot paths are the ones a Jest project resolves', () => {
    const resolvedNative = resolvePolicy({ snapshot: native }).snapshot
    const resolvedJest = resolvePolicy(jestPolicy).snapshot
    assert.deepEqual(resolvedNative.dirName, resolvedJest.dirName)
    assert.deepEqual(resolvedNative.extension, resolvedJest.extension)
  })

  test("the obsolete rule and the inline indent are Jest's", () => {
    assert.ok(jest !== undefined)
    assert.deepEqual(native.obsolete, jest.obsolete)
    assert.equal(native.inline?.indent, jest.inline?.indent)
  })

  test("the printer is the native one, never the Jest dialect's", () => {
    assert.deepEqual(native.printer, printer)
    assert.notDeepEqual(native.printer, jest?.printer)
  })
})
