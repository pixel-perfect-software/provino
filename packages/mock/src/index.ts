// @provino/mock: mock functions, spies, replaced properties and stubs, with a per-file registry.
// Neutral: every Jest/Vitest difference is a `MockPolicy` value the dialect supplies.
export { MockError, MockTypeError } from './errors.ts'
export { createMockFn, isMockFunction, MOCK_BRAND, MOCK_EXPLICIT_NAME } from './mock-fn.ts'
export {
  type AutomockIntrinsics,
  type AutomockMaker,
  type AutomockMode,
  automock,
} from './module/automock.ts'
export {
  createRootMockIndex,
  type FindManualMockOptions,
  findManualMock,
  type ManualMock,
  type RootMockIndex,
  type RootMockIndexOptions,
} from './module/manual-mocks.ts'
export type { ModuleMessageCode } from './module/messages.ts'
export {
  createModuleMockRegistry,
  type MockDecision,
  type ModuleMockRegistry,
  type ModuleMockRegistryOptions,
  type RegisterOptions,
} from './module/registry.ts'
export { createMockRegistry, type MockCleanupConfig, type MockRegistry } from './registry.ts'
export { replaceProperty, spyOn } from './spy.ts'
export { createStubs } from './stubs.ts'
export type {
  ClassLike,
  CreateMockOptions,
  FunctionLike,
  Mock,
  Mocked,
  MockedClass,
  MockedFunction,
  MockedObject,
  MockImplementation,
  MockInstance,
  MockParameters,
  MockResult,
  MockReturn,
  MockSettledResult,
  MockState,
  MockTarget,
  Replaced,
  SpiedGetter,
  SpiedMethod,
  SpiedSetter,
  SpyableKeys,
  Stubs,
  UnknownFunction,
} from './types.ts'
