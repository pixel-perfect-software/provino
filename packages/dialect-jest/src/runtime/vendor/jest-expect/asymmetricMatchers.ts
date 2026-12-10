/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 *
 */

import {
  equals,
  getObjectKeys,
  isA,
  iterableEquality,
  subsetEquality,
} from '@jest/expect-utils';
import {isInstanceOf, isIntrinsic} from '../file-realm.ts'; // provino: checks against the file realm's built-ins too (realm tier)
import {lazyUtils, pluralize} from './lazy-jest-packages.ts'; // provino: loaded on first use (T7.12), same package and version: see ./lazy-jest-packages.ts
import {getCustomEqualityTesters, getState} from './jestMatchersObject.ts'; // provino: .ts extension (Node ESM)
import type {
  AsymmetricMatcher as AsymmetricMatcherInterface,
  MatcherContext,
  MatcherState,
} from './types.ts'; // provino: .ts extension (Node ESM)

const functionToString = Function.prototype.toString;

function fnNameFor(func: () => unknown) {
  if (func.name) {
    return func.name;
  }

  const matches = functionToString
    .call(func)
    .match(/^(?:async)?\s*function\s*\*?\s*([\w$]+)\s*\(/);
  return matches ? matches[1] : '<anonymous>';
}

// provino: `jest-matcher-utils` is read when `utils` is first used, not when this module loads.
const utils = lazyUtils({iterableEquality, subsetEquality}, true);

export function hasProperty(
  obj: object | null,
  property: string | symbol,
): boolean {
  if (!obj) {
    return false;
  }

  if (Object.prototype.hasOwnProperty.call(obj, property)) {
    return true;
  }

  return hasProperty(Object.getPrototypeOf(obj), property);
}

export abstract class AsymmetricMatcher<
  T,
> implements AsymmetricMatcherInterface {
  $$typeof: symbol = Symbol.for('jest.asymmetricMatcher'); // provino: type (isolatedDeclarations)

  // provino: fields instead of parameter properties (erasableSyntaxOnly)
  protected sample: T;
  protected inverse: boolean;

  constructor(sample: T, inverse = false) {
    this.sample = sample;
    this.inverse = inverse;
  }

  protected getMatcherContext(): MatcherContext {
    return {
      customTesters: getCustomEqualityTesters(),
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      dontThrow: () => {},
      ...getState<MatcherState>(),
      equals,
      isNot: this.inverse,
      utils,
    };
  }

  abstract asymmetricMatch(other: unknown): boolean;
  abstract toString(): string;
  getExpectedType?(): string;
  toAsymmetricMatcher?(): string;
}

class Any extends AsymmetricMatcher<any> {
  constructor(sample: unknown) {
    if (sample === undefined) {
      throw new TypeError(
        'any() expects to be passed a constructor function. ' +
          'Please pass one or use anything() to match any object.',
      );
    }
    super(sample);
  }

  asymmetricMatch(other: unknown): boolean { // provino: return type (isolatedDeclarations)
    if (isIntrinsic(this.sample, 'String')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      // eslint-disable-next-line unicorn/no-instanceof-builtins
      return typeof other === 'string' || isInstanceOf(other, 'String'); // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
    }

    if (isIntrinsic(this.sample, 'Number')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      // eslint-disable-next-line unicorn/no-instanceof-builtins
      return typeof other === 'number' || isInstanceOf(other, 'Number'); // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
    }

    if (isIntrinsic(this.sample, 'Function')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      // eslint-disable-next-line unicorn/no-instanceof-builtins
      return typeof other === 'function' || isInstanceOf(other, 'Function'); // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
    }

    if (isIntrinsic(this.sample, 'Boolean')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      // eslint-disable-next-line unicorn/no-instanceof-builtins
      return typeof other === 'boolean' || isInstanceOf(other, 'Boolean'); // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
    }

    if (isIntrinsic(this.sample, 'BigInt')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      // eslint-disable-next-line unicorn/no-instanceof-builtins
      return typeof other === 'bigint' || isInstanceOf(other, 'BigInt'); // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
    }

    if (isIntrinsic(this.sample, 'Symbol')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      // eslint-disable-next-line unicorn/no-instanceof-builtins
      return typeof other === 'symbol' || isInstanceOf(other, 'Symbol'); // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
    }

    if (isIntrinsic(this.sample, 'Object')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      return typeof other === 'object';
    }

    if (isIntrinsic(this.sample, 'Array')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      return Array.isArray(other);
    }

    return other instanceof this.sample;
  }

  toString() {
    return 'Any';
  }

  override getExpectedType(): string { // provino: return type (isolatedDeclarations)
    if (isIntrinsic(this.sample, 'String')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      return 'string';
    }

    if (isIntrinsic(this.sample, 'Number')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      return 'number';
    }

    if (isIntrinsic(this.sample, 'Function')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      return 'function';
    }

    if (isIntrinsic(this.sample, 'Object')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      return 'object';
    }

    if (isIntrinsic(this.sample, 'Boolean')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      return 'boolean';
    }

    if (isIntrinsic(this.sample, 'Array')) { // provino: the file realm's built-in too (realm tier): see ../file-realm.ts
      return 'array';
    }

    return fnNameFor(this.sample);
  }

  override toAsymmetricMatcher() {
    return `Any<${fnNameFor(this.sample)}>`;
  }
}

class Anything extends AsymmetricMatcher<void> {
  asymmetricMatch(other: unknown): boolean { // provino: return type (isolatedDeclarations)
    return other != null;
  }

  toString() {
    return 'Anything';
  }

  // No getExpectedType method, because it matches either null or undefined.

  override toAsymmetricMatcher() {
    return 'Anything';
  }
}

class ArrayContaining extends AsymmetricMatcher<Array<unknown>> {
  constructor(sample: Array<unknown>, inverse = false) {
    super(sample, inverse);
  }

  asymmetricMatch(other: unknown): boolean { // provino: return type (isolatedDeclarations)
    if (!Array.isArray(this.sample)) {
      throw new TypeError(
        `You must provide an array to ${this.toString()}, not '${typeof this
          .sample}'.`,
      );
    }

    const matcherContext = this.getMatcherContext();
    const result =
      this.sample.length === 0 ||
      (Array.isArray(other) &&
        this.sample.every(item =>
          other.some(another =>
            equals(item, another, matcherContext.customTesters),
          ),
        ));

    return this.inverse ? !result : result;
  }

  toString() {
    return `Array${this.inverse ? 'Not' : ''}Containing`;
  }

  override getExpectedType() {
    return 'array';
  }
}

class ArrayOf extends AsymmetricMatcher<unknown> {
  asymmetricMatch(other: unknown): boolean { // provino: return type (isolatedDeclarations)
    const matcherContext = this.getMatcherContext();
    const result =
      Array.isArray(other) &&
      other.every(item =>
        equals(this.sample, item, matcherContext.customTesters),
      );

    return this.inverse ? !result : result;
  }

  toString() {
    return `${this.inverse ? 'Not' : ''}ArrayOf`;
  }

  override getExpectedType() {
    return 'array';
  }
}

class ObjectContaining extends AsymmetricMatcher<
  Record<string | symbol, unknown>
> {
  constructor(sample: Record<string | symbol, unknown>, inverse = false) {
    super(sample, inverse);
  }

  asymmetricMatch(other: any): boolean { // provino: return type (isolatedDeclarations)
    // Ensures that the argument passed to the objectContaining method is an object
    if (typeof this.sample !== 'object') {
      throw new TypeError(
        `You must provide an object to ${this.toString()}, not '${typeof this
          .sample}'.`,
      );
    }

    // Ensures that the argument passed to the expect function is an object
    // This is necessary to avoid matching of non-object values
    // Arrays are a special type of object, but having a valid match with a standard object
    // does not make sense, hence we do a simple array check
    if (typeof other !== 'object' || Array.isArray(other)) {
      return false;
    }

    let result = true;

    const matcherContext = this.getMatcherContext();
    const objectKeys = getObjectKeys(this.sample);

    for (const key of objectKeys) {
      if (
        !hasProperty(other, key) ||
        !equals(this.sample[key], other[key], matcherContext.customTesters)
      ) {
        result = false;
        break;
      }
    }

    return this.inverse ? !result : result;
  }

  toString() {
    return `Object${this.inverse ? 'Not' : ''}Containing`;
  }

  override getExpectedType() {
    return 'object';
  }
}

class StringContaining extends AsymmetricMatcher<string> {
  constructor(sample: string, inverse = false) {
    if (!isA('String', sample)) {
      throw new Error('Expected is not a string');
    }
    super(sample, inverse);
  }

  asymmetricMatch(other: unknown): boolean { // provino: return type (isolatedDeclarations)
    const result = isA<string>('String', other) && other.includes(this.sample);

    return this.inverse ? !result : result;
  }

  toString() {
    return `String${this.inverse ? 'Not' : ''}Containing`;
  }

  override getExpectedType() {
    return 'string';
  }
}

class StringMatching extends AsymmetricMatcher<RegExp> {
  constructor(sample: string | RegExp, inverse = false) {
    if (!isA('String', sample) && !isA('RegExp', sample)) {
      throw new Error('Expected is not a String or a RegExp');
    }
    super(new RegExp(sample), inverse);
  }

  asymmetricMatch(other: unknown): boolean { // provino: return type (isolatedDeclarations)
    const result = isA<string>('String', other) && this.sample.test(other);

    return this.inverse ? !result : result;
  }

  toString() {
    return `String${this.inverse ? 'Not' : ''}Matching`;
  }

  override getExpectedType() {
    return 'string';
  }
}

class CloseTo extends AsymmetricMatcher<number> {
  private readonly precision: number;

  constructor(sample: number, precision = 2, inverse = false) {
    if (!isA('Number', sample)) {
      throw new Error('Expected is not a Number');
    }

    if (!isA('Number', precision)) {
      throw new Error('Precision is not a Number');
    }

    super(sample);
    this.inverse = inverse;
    this.precision = precision;
  }

  asymmetricMatch(other: unknown): boolean { // provino: return type (isolatedDeclarations)
    if (!isA<number>('Number', other)) {
      return false;
    }
    let result: boolean;
    if (
      other === Number.POSITIVE_INFINITY &&
      this.sample === Number.POSITIVE_INFINITY
    ) {
      result = true; // Infinity - Infinity is NaN
    } else if (
      other === Number.NEGATIVE_INFINITY &&
      this.sample === Number.NEGATIVE_INFINITY
    ) {
      result = true; // -Infinity - -Infinity is NaN
    } else {
      result =
        Math.abs(this.sample - other) < Math.pow(10, -this.precision) / 2;
    }
    return this.inverse ? !result : result;
  }

  toString() {
    return `Number${this.inverse ? 'Not' : ''}CloseTo`;
  }

  override getExpectedType() {
    return 'number';
  }

  override toAsymmetricMatcher(): string {
    return [
      this.toString(),
      this.sample,
      `(${pluralize('digit', this.precision)})`,
    ].join(' ');
  }
}

export const any = (expectedObject: unknown): Any => new Any(expectedObject);
export const anything = (): Anything => new Anything();
export const arrayContaining = (sample: Array<unknown>): ArrayContaining =>
  new ArrayContaining(sample);
export const arrayNotContaining = (sample: Array<unknown>): ArrayContaining =>
  new ArrayContaining(sample, true);
export const arrayOf = (sample: unknown): ArrayOf => new ArrayOf(sample);
export const notArrayOf = (sample: unknown): ArrayOf =>
  new ArrayOf(sample, true);
export const objectContaining = (
  sample: Record<string, unknown>,
): ObjectContaining => new ObjectContaining(sample);
export const objectNotContaining = (
  sample: Record<string, unknown>,
): ObjectContaining => new ObjectContaining(sample, true);
export const stringContaining = (expected: string): StringContaining =>
  new StringContaining(expected);
export const stringNotContaining = (expected: string): StringContaining =>
  new StringContaining(expected, true);
export const stringMatching = (expected: string | RegExp): StringMatching =>
  new StringMatching(expected);
export const stringNotMatching = (expected: string | RegExp): StringMatching =>
  new StringMatching(expected, true);
export const closeTo = (expected: number, precision?: number): CloseTo =>
  new CloseTo(expected, precision);
export const notCloseTo = (expected: number, precision?: number): CloseTo =>
  new CloseTo(expected, precision, true);
