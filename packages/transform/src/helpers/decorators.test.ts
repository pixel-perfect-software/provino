// The decorator helpers' semantics: what legacy decorators (experimentalDecorators) need at run
// time, with and without `Reflect.decorate` and `Reflect.metadata` (the reflect-metadata polyfill).
import { describe, expect, test } from 'provino'
import { DECORATOR_HELPERS, type DecoratorHelper, helperDeclaration } from './decorators.ts'

/** A helper as a function, run with `reflect` standing in for the global `Reflect`. */
function load(name: DecoratorHelper, reflect?: object): (...args: unknown[]) => unknown {
  const factory = new Function('Reflect', `${helperDeclaration(name, 'helper')}\nreturn helper`)
  const helper: unknown = factory(reflect)
  if (typeof helper !== 'function') throw new Error('not a function')
  return (...args) => Reflect.apply(helper, undefined, args)
}

describe('declarations', () => {
  test('one helper per name, each a one-line function declaration with the local name', () => {
    expect(Object.keys(DECORATOR_HELPERS).sort()).toEqual([
      'decorate',
      'decorateMetadata',
      'decorateParam',
    ])
    for (const name of Object.keys(DECORATOR_HELPERS) as DecoratorHelper[]) {
      const text = helperDeclaration(name, '_local')
      expect(text.startsWith('function _local(')).toBe(true)
      expect(text).not.toContain('\n')
      expect(text).not.toContain('//')
    }
  })
})

describe('decorate, without Reflect.decorate', () => {
  const decorate = load('decorate')

  test('a class: decorators run last to first and a returned value replaces the class', () => {
    const order: string[] = []
    class Original {}
    class Replacement {}
    const first = (target: unknown): undefined => {
      order.push(`first:${(target as { name: string }).name}`)
    }
    const second = (): typeof Replacement => {
      order.push('second')
      return Replacement
    }
    const result = decorate([first, second], Original)
    expect(order).toEqual(['second', 'first:Replacement'])
    expect(result).toBe(Replacement)
  })

  test('a class: a decorator that returns nothing keeps the class', () => {
    class Original {}
    expect(decorate([() => undefined], Original)).toBe(Original)
  })

  test('empty slots in the list are skipped', () => {
    class Original {}
    expect(decorate([undefined, null, () => undefined], Original)).toBe(Original)
  })

  test('a method: a null descriptor is read from the target, and the result is defined on it', () => {
    class Target {
      m(): string {
        return 'm'
      }
    }
    const seen: unknown[] = []
    const wrap = (
      target: unknown,
      key: unknown,
      descriptor: PropertyDescriptor,
    ): PropertyDescriptor => {
      seen.push(target, key, descriptor)
      const original = descriptor.value as () => string
      return { ...descriptor, value: () => `wrapped ${original()}` }
    }
    const result = decorate([wrap], Target.prototype, 'm', null)
    expect(seen[0]).toBe(Target.prototype)
    expect(seen[1]).toBe('m')
    expect((seen[2] as PropertyDescriptor).value).toBeTypeOf('function')
    expect(new Target().m()).toBe('wrapped m')
    expect((result as PropertyDescriptor).value).toBe(Target.prototype.m)
  })

  test('a property: the decorator gets an undefined descriptor and nothing is defined for no result', () => {
    const target = {}
    const seen: unknown[] = []
    const result = decorate(
      [(...args: unknown[]) => void seen.push(...args)],
      target,
      'x',
      undefined,
    )
    expect(seen).toEqual([target, 'x', undefined])
    expect(result).toBeUndefined()
    expect(Object.hasOwn(target, 'x')).toBe(false)
  })

  test('a property: a descriptor a decorator returns is defined', () => {
    const target = {}
    decorate([() => ({ value: 7, configurable: true })], target, 'x', undefined)
    expect((target as { x: number }).x).toBe(7)
  })

  test('three arguments call the decorator with target and key only', () => {
    const seen: unknown[][] = []
    decorate([(...args: unknown[]) => void seen.push(args)], {}, 'k')
    expect(seen[0]?.length).toBe(2)
  })

  test('a decorator that returns a falsy value keeps the previous result', () => {
    const target = {}
    const kept = { value: 1, configurable: true }
    const result = decorate([() => kept, () => 0], target, 'x', undefined)
    expect(result).toBe(kept)
    expect((target as { x: number }).x).toBe(1)
  })
})

describe('decorate, with Reflect.decorate', () => {
  test('it is used, with the descriptor already read, and its result is what comes back', () => {
    const calls: unknown[][] = []
    const reflected = { value: 'from reflect', configurable: true }
    const reflect = {
      decorate: (...args: unknown[]) => {
        calls.push(args)
        return reflected
      },
    }
    const decorate = load('decorate', reflect)
    class Target {
      m(): void {}
    }
    const decorators = [() => undefined]
    const original = Target.prototype.m
    expect(decorate(decorators, Target.prototype, 'm', null)).toBe(reflected)
    expect(calls[0]?.[0]).toBe(decorators)
    expect(calls[0]?.[1]).toBe(Target.prototype)
    expect(calls[0]?.[2]).toBe('m')
    const passed = calls[0]?.[3]
    expect(passed).toMatchObject({ value: original })
  })

  test('a class goes through it too, and the decorators are not run by the helper', () => {
    const ran: string[] = []
    const reflect = { decorate: () => 'decorated' }
    const decorate = load('decorate', reflect)
    expect(decorate([() => void ran.push('ran')], class {})).toBe('decorated')
    expect(ran).toEqual([])
  })

  test('a Reflect without decorate falls back to running the decorators', () => {
    const decorate = load('decorate', {})
    class Original {}
    expect(decorate([() => undefined], Original)).toBe(Original)
  })

  test('a member result from Reflect.decorate is defined on the target', () => {
    const decorate = load('decorate', { decorate: () => ({ value: 3, configurable: true }) })
    const target = {}
    decorate([], target, 'x', undefined)
    expect((target as { x: number }).x).toBe(3)
  })
})

describe('decorateMetadata', () => {
  test('without Reflect.metadata it makes nothing, which decorate then skips', () => {
    expect(load('decorateMetadata')('design:type', String)).toBeUndefined()
    expect(load('decorateMetadata', {})('design:type', String)).toBeUndefined()
  })

  test('with Reflect.metadata it returns the decorator Reflect.metadata makes', () => {
    const made = (): undefined => undefined
    const calls: unknown[][] = []
    const metadata = load('decorateMetadata', {
      metadata: (...args: unknown[]) => {
        calls.push(args)
        return made
      },
    })
    expect(metadata('design:paramtypes', [Number])).toBe(made)
    expect(calls).toEqual([['design:paramtypes', [Number]]])
  })
})

describe('decorateParam', () => {
  test('the decorator is called with the target, the key and the parameter index', () => {
    const seen: unknown[] = []
    const param = load('decorateParam')
    const decorator = param(2, (...args: unknown[]) => void seen.push(...args)) as (
      target: unknown,
      key: unknown,
    ) => void
    const target = {}
    decorator(target, 'm')
    expect(seen).toEqual([target, 'm', 2])
  })

  test('it returns nothing from the decorator, so decorate keeps the previous result', () => {
    const param = load('decorateParam')
    const decorator = param(0, () => 'ignored') as (target: unknown, key: unknown) => unknown
    expect(decorator({}, 'm')).toBeUndefined()
  })

  test('parameter decorators apply in the order decorate gives them (last first)', () => {
    const decorate = load('decorate')
    const param = load('decorateParam')
    const order: number[] = []
    const record = (index: number) => () => void order.push(index)
    decorate([param(0, record(0)), param(1, record(1))], {}, 'm', undefined)
    expect(order).toEqual([1, 0])
  })
})
