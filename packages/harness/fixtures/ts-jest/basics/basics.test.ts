import { describe, expect, jest, test } from '@jest/globals'
import { area, Color, Dir, Point, Util, up } from './lib'
import { element } from './view'

test('a local enum has forward and reverse mappings', () => {
  expect(Color.Red).toBe(0)
  expect(Color.Green).toBe(5)
  expect(Color[5]).toBe('Green')
})

test('a const enum member reads as its value', () => {
  expect(Dir.Down).toBe('DOWN')
  expect(up).toBe('UP')
})

test('a namespace holds its exports', () => {
  expect(Util.twice(4)).toBe(8)
  expect(Util.label()).toBe('util')
})

test('parameter properties become fields', () => {
  const point = new Point(1)
  expect(point.x).toBe(1)
  expect(point.sum()).toBe(3)
})

test('a type-only import leaves nothing behind', () => {
  expect(area({ w: 2, h: 3 })).toBe(6)
})

test('classic JSX calls the configured factory', () => {
  expect(element).toEqual({ tag: 'div', props: { id: 'a' }, children: ['text'] })
})
