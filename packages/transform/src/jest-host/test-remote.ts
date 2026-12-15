// Test support for the transform service and the remote host: the fixture project, a config for a
// transformer module, and a client that reaches a service in this process.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  JsonValue,
  SerializedTransformConfig,
  TransformRequest,
  TransformServiceClient,
  TransformServiceReply,
  TransformServiceRequest,
} from '@provino/types'

export const fixture: string = fileURLToPath(
  new URL('../../fixtures/jest-host/', import.meta.url),
).replace(/\/$/, '')
export const testFile: string = join(fixture, 'src/greeter.test.ts')

interface Tool {
  readonly module: string
  readonly options: JsonValue
}
export const tools: Readonly<Record<'babel-jest' | 'ts-jest' | '@swc/jest', Tool>> = {
  'babel-jest': { module: fileURLToPath(import.meta.resolve('babel-jest')), options: {} },
  'ts-jest': {
    module: fileURLToPath(import.meta.resolve('ts-jest')),
    options: { tsconfig: 'tsconfig.json', diagnostics: false },
  },
  '@swc/jest': {
    module: fileURLToPath(import.meta.resolve('@swc/jest')),
    options: { jsc: { parser: { syntax: 'typescript' }, target: 'es2022' } },
  },
}

export function projectConfig(rootDir: string): Record<string, JsonValue> {
  return {
    rootDir,
    cwd: rootDir,
    id: 'fixture',
    globals: {},
    testMatch: [],
    testRegex: [],
    moduleFileExtensions: ['js', 'ts'],
    transform: [],
    extensionsToTreatAsEsm: [],
    testPathIgnorePatterns: [],
    cacheDirectory: join(rootDir, '.work', 'cache'),
    fakeTimers: {},
    setupFiles: [],
    testEnvironmentOptions: {},
    injectGlobals: true,
  }
}

export function configFor(
  module: string,
  options: JsonValue,
  pattern = '^.+\\.tsx?$',
  rootDir: string = fixture,
): SerializedTransformConfig {
  return {
    rules: [{ pattern, transformer: { module, export: 'default' }, options }],
    ignorePatterns: ['/node_modules/'],
    config: projectConfig(rootDir),
    hoistedMarkers: ['_getJestObj'],
  }
}

export function requestFor(filename: string, source: string, instrument = false): TransformRequest {
  return { filename, source, role: 'test', consumer: 'require', instrument }
}

/**
 * Makes `temp()`: a scratch directory that is removed after the test file's tests. `afterFile` is
 * the test file's own after-all hook (`afterAll` from `provino`), which a helper may not import.
 */
export function tempDirs(afterFile: (hook: () => void) => void): () => string {
  const made: { remove(): void }[] = []
  afterFile(() => {
    for (const dir of made.splice(0)) dir.remove()
  })
  return () => {
    const dir = scratch()
    made.push(dir)
    return dir.dir
  }
}

/** A scratch directory under the OS temp dir, and its removal. */
export function scratch(): { readonly dir: string; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'provino-service-'))
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

/** A CommonJS transformer module in `dir`: `body` is its text. Returns its path. */
export function writeTransformer(dir: string, name: string, body: string): string {
  const path = join(dir, name)
  writeFileSync(path, body)
  return path
}

/** What a service offers a client in this process. */
export interface InProcessService {
  serve(
    request: TransformServiceRequest,
  ): TransformServiceReply | Promise<TransformServiceReply> | null
}

/** A client that hands each request to `service`; `log` records what was asked. */
export function clientFor(
  service: InProcessService,
  log: TransformServiceRequest[] = [],
): TransformServiceClient {
  return {
    request(request) {
      log.push(request)
      return service.serve(request) ?? { kind: 'done' }
    },
  }
}
