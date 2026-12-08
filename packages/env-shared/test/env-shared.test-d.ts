// The public API of @provino/env-shared.
import {
  callerFileName,
  leakReport,
  linkWindowIdentity,
  linkWindowImpl,
  linkWindowRoots,
  type Populated,
  type PopulateOptions,
  type PropertySnapshot,
  populateGlobal,
  snapshotProperties,
} from '@provino/env-shared'
import { expectTypeOf } from 'expect-type'

expectTypeOf(callerFileName).parameter(0).toEqualTypeOf<() => unknown>()
expectTypeOf(callerFileName).returns.toEqualTypeOf<string | undefined>()
// @ts-expect-error: the getter is a function, not a name
callerFileName('populate')

expectTypeOf(populateGlobal).parameter(0).toEqualTypeOf<object>()
expectTypeOf(populateGlobal).parameter(1).toEqualTypeOf<object>()
expectTypeOf(populateGlobal).returns.toEqualTypeOf<Populated>()
expectTypeOf<Populated['keys']>().toEqualTypeOf<ReadonlySet<string>>()
expectTypeOf<Populated['originals']>().toEqualTypeOf<
  ReadonlyMap<string | symbol, PropertyDescriptor>
>()
expectTypeOf<Populated['restore']>().toEqualTypeOf<() => void>()
expectTypeOf<PopulateOptions>().toEqualTypeOf<{
  readonly bindFunctions?: boolean
  readonly keepStatics?: boolean
  readonly additionalKeys?: readonly string[]
  readonly selfReferences?: boolean
  readonly selfReferenceAccessors?: boolean
  readonly nodeInternalKeys?: readonly string[]
  readonly replaceableAccessors?: boolean
  readonly ownKeysOnly?: boolean
}>()

// @ts-expect-error: the window must be an object
populateGlobal(globalThis, 1)
// @ts-expect-error: options are not a list of keys
populateGlobal(globalThis, {}, ['window'])
// @ts-expect-error: the key list is readonly strings
populateGlobal(globalThis, {}, { additionalKeys: [1] })
// @ts-expect-error: Node's keys are a list of names, not one name
populateGlobal(globalThis, {}, { nodeInternalKeys: 'File' })
// @ts-expect-error: ownKeysOnly is a flag, not a list of keys
populateGlobal(globalThis, {}, { ownKeysOnly: ['window'] })
// @ts-expect-error: replaceableAccessors is on or off, not a list of keys
populateGlobal(globalThis, {}, { replaceableAccessors: ['event'] })

expectTypeOf(snapshotProperties).parameter(0).toEqualTypeOf<object>()
expectTypeOf(snapshotProperties).returns.toEqualTypeOf<PropertySnapshot>()
expectTypeOf<PropertySnapshot['restore']>().toEqualTypeOf<() => readonly (string | symbol)[]>()

// @ts-expect-error: a snapshot is of an object, not a primitive
snapshotProperties(1)

expectTypeOf(leakReport).parameter(0).toEqualTypeOf<readonly (string | symbol)[]>()
expectTypeOf(leakReport).returns.toEqualTypeOf<
  { readonly leakedGlobals: readonly string[] } | undefined
>()
// @ts-expect-error a key is a string or a symbol
leakReport([1])

expectTypeOf(linkWindowRoots).parameters.toEqualTypeOf<[global: object, win: object]>()
expectTypeOf(linkWindowRoots).returns.toEqualTypeOf<readonly string[]>()

// @ts-expect-error: the window must be an object
linkWindowRoots(globalThis, 'window')
// @ts-expect-error: both the global and the window are needed
linkWindowRoots(globalThis)

expectTypeOf(linkWindowImpl).parameters.toEqualTypeOf<[global: object, win: object]>()
expectTypeOf(linkWindowImpl).returns.toEqualTypeOf<boolean>()

// @ts-expect-error: the window must be an object
linkWindowImpl(globalThis, 'window')
// @ts-expect-error: both the global and the window are needed
linkWindowImpl(globalThis)

expectTypeOf(linkWindowIdentity).parameters.toEqualTypeOf<[global: object, win: object]>()
expectTypeOf(linkWindowIdentity).returns.toEqualTypeOf<readonly string[]>()

// @ts-expect-error: the window must be an object
linkWindowIdentity(globalThis, 'window')
// @ts-expect-error: both the global and the window are needed
linkWindowIdentity(globalThis)
