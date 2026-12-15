// Which transform services a run needs, decided from its projects alone: no thread, no transformer.
// `run.ts` imports this file statically; the services themselves (`services.ts`) load only for a
// project with transform rules.
import type { SerializedCoverageConfig, SerializedLoaderConfig } from '@provino/types'

/**
 * What one service is started for.
 * @internal
 */
export interface ServiceSpec {
  /** What makes two projects one setup: the same transform, loader config and root. */
  readonly key: string
  /** Names the project in a warning. */
  readonly label: string
  readonly root: string
  readonly config: SerializedLoaderConfig
  /** The files the run loads first, in the order the workers ask for them. */
  readonly priority: readonly string[]
  readonly coverage?: SerializedCoverageConfig
}

/** What `serviceSpecsFor` reads of a project of the run. */
export interface ServiceMember {
  readonly name: string
  readonly rootDir: string
  readonly config: {
    readonly loader: SerializedLoaderConfig
    readonly setupFiles: readonly string[]
    readonly setupFilesAfterEnv: readonly string[]
    readonly coverage?: SerializedCoverageConfig | undefined
  }
  /** The project's test files in queue order. */
  readonly files: readonly string[]
}

/**
 * The services a run needs: one for each distinct transform setup among the projects that have
 * transform rules and a file to run. Projects of one setup share it, and its priority is theirs
 * in turn: the setup files, then the test files in queue order.
 * @internal
 */
export function serviceSpecsFor(members: readonly ServiceMember[]): ServiceSpec[] {
  const byKey = new Map<string, ServiceSpec>()
  for (const member of members) {
    const { loader } = member.config
    if ((loader.transform?.rules.length ?? 0) === 0 || member.files.length === 0) continue
    const key = JSON.stringify([member.rootDir, loader])
    const priority = [
      ...member.config.setupFiles,
      ...member.config.setupFilesAfterEnv,
      ...member.files,
    ]
    const known = byKey.get(key)
    byKey.set(
      key,
      known === undefined
        ? {
            key,
            label: member.name,
            root: member.rootDir,
            config: loader,
            priority,
            ...(member.config.coverage === undefined ? {} : { coverage: member.config.coverage }),
          }
        : { ...known, priority: [...known.priority, ...priority] },
    )
  }
  return [...byKey.values()]
}
