export namespace N {
  export const a = 1
  export function getA(): number {
    return a
  }
}

export namespace N {
  export const b = 2
  export function sum(): number {
    return a + b
  }
}
