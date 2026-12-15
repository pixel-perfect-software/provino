import type { Shape } from './types'

export enum Color {
  Red,
  Green = 5,
}

export const enum Dir {
  Up = 'UP',
  Down = 'DOWN',
}

export namespace Util {
  export const twice = (n: number): number => n * 2
  export function label(): string {
    return 'util'
  }
}

export class Point {
  constructor(
    public x: number,
    private y: number = 2,
  ) {}
  sum(): number {
    return this.x + this.y
  }
}

export function area(shape: Shape): number {
  return shape.w * shape.h
}

export const up: Dir = Dir.Up
