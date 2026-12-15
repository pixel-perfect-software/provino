import './meta'
import { type Alias, Mode } from './mode'

function mark(): PropertyDecorator {
  return () => undefined
}

function param(): ParameterDecorator {
  return () => undefined
}

function klass(): ClassDecorator {
  return () => undefined
}

export class Local {}

@klass()
export class Service {
  @mark() name!: string
  @mark() count!: number
  @mark() flag!: boolean
  @mark() local!: Local
  @mark() mode!: Mode
  @mark() alias!: Alias
  @mark() when!: Date
  @mark() list!: string[]
  @mark() either!: string | number
  constructor(@param() first: Local, second: Mode, third: string) {
    void [first, second, third]
  }
}
