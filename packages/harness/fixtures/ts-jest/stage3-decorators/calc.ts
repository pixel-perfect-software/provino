export const calls: string[] = []

function logged(
  value: (this: unknown, n: number) => number,
  context: ClassMethodDecoratorContext,
): (this: unknown, n: number) => number {
  return function (this: unknown, n: number): number {
    calls.push(`${String(context.name)}(${n})`)
    return value.call(this, n)
  }
}

export class Calc {
  @logged double(n: number): number {
    return n * 2
  }

  accessor total = 10
}
