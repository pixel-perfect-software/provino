import { Mode } from './enums'

export function pick(first: boolean): string {
  return first ? Mode.A : Mode.B
}
