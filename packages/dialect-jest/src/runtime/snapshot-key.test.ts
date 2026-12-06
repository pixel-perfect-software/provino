import { expect, test } from 'provino'
import { jestSnapshotKey, jestSnapshotKeyToTestName } from './snapshot-key.ts'

test('a key escapes each kind of line break and keeps the rest of the name', () => {
  expect(jestSnapshotKey('adds', 1)).toBe('adds 1')
  expect(jestSnapshotKey('a\nb', 2)).toBe('a\\nb 2')
  expect(jestSnapshotKey('a\r\nb', 1)).toBe('a\\r\\nb 1')
  expect(jestSnapshotKey('a\rb', 1)).toBe('a\\rb 1')
  expect(jestSnapshotKey('a\n\r\n\rb: hint\nmore', 3)).toBe('a\\n\\r\\n\\rb: hint\\nmore 3')
})

test('the inverse drops the count and turns every escaped break back into a break', () => {
  for (const name of ['adds', 'a\nb', 'a\r\nb', 'a\rb', 'block\nname inside: hint\nline']) {
    expect(jestSnapshotKeyToTestName(jestSnapshotKey(name, 4))).toBe(name)
  }
  // A backslash and an `n` the name held itself reads back as a break, as in Jest 30.
  expect(jestSnapshotKeyToTestName(jestSnapshotKey('a \\n b', 1))).toBe('a \n b')
  expect(jestSnapshotKeyToTestName('name 12')).toBe('name')
})
