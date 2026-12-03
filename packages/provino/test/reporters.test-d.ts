// The public API of provino/reporters (B31, D235): the built-in reporters take the user's options
// only, and the names the freeze removed are gone.
import { expectTypeOf } from 'expect-type'
import {
  agentReporter,
  type DetectOptions,
  defaultReporter,
  detectOutput,
  dotReporter,
  type EnvVars,
  type GitHubActionsReporterOptions,
  githubActionsReporter,
  type JUnitReporterOptions,
  junitReporter,
  type NormalizedJsonReporterOptions,
  normalizedJsonReporter,
  type OutputEnvironment,
  type Reporter,
  type TextReporterOptions,
  type TextSink,
  type TextStyle,
  verboseReporter,
} from 'provino/reporters'

declare const sink: TextSink

// A text reporter takes where it writes and how it looks, and no policy slice or dialect hook.
expectTypeOf<keyof TextReporterOptions>().toEqualTypeOf<
  'stream' | 'color' | 'live' | 'columns' | 'silent' | 'noStackTrace' | 'expand'
>()
for (const make of [defaultReporter, verboseReporter, dotReporter, agentReporter]) {
  expectTypeOf(make({ stream: sink, color: true, columns: 100 })).toEqualTypeOf<Reporter>()
}
expectTypeOf<keyof GitHubActionsReporterOptions>().toEqualTypeOf<'stream' | 'workspace'>()
expectTypeOf(githubActionsReporter({ stream: sink })).toEqualTypeOf<Reporter>()
expectTypeOf<keyof JUnitReporterOptions>().toEqualTypeOf<'outputFile' | 'stream' | 'name'>()
expectTypeOf(junitReporter({ outputFile: 'junit.xml' })).toEqualTypeOf<Reporter>()
expectTypeOf<keyof NormalizedJsonReporterOptions>().toEqualTypeOf<
  'outputFile' | 'stream' | 'suite' | 'runner' | 'runnerVersion'
>()
expectTypeOf(
  normalizedJsonReporter({ suite: 's', runner: 'r', runnerVersion: '1' }),
).toEqualTypeOf<Reporter>()
// @ts-expect-error the machine and the clock are the host's, not options
normalizedJsonReporter({ suite: 's', runner: 'r', runnerVersion: '1', now: () => 0 })
// @ts-expect-error junit's clock is the host's too
junitReporter({ outputFile: 'junit.xml', now: () => 0 })

// `color`, as the `--color` flag spells it (D235).
expectTypeOf<OutputEnvironment['color']>().toEqualTypeOf<boolean>()
expectTypeOf<DetectOptions['color']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<DetectOptions['env']>().toEqualTypeOf<EnvVars | undefined>()
expectTypeOf(detectOutput({ env: { CI: '1' } })).toEqualTypeOf<OutputEnvironment>()
expectTypeOf<TextStyle['bold']>().toEqualTypeOf<(text: string) => string>()

// @ts-expect-error the report policy slice is the host's, not an option
defaultReporter({ stream: sink, report: { displaySeparator: ' > ' } })
// @ts-expect-error a dialect's failure text is the host's too
verboseReporter({ stream: sink, failureText: () => undefined })
// @ts-expect-error the British spelling is gone (D235)
dotReporter({ stream: sink, colour: true })
// @ts-expect-error junit takes no policy slice either
junitReporter({ outputFile: 'junit.xml', report: {} })
// @ts-expect-error github-actions needs somewhere to write
githubActionsReporter({})

// The names the freeze removed are gone (D235).
// @ts-expect-error no DefaultReporterOptions alias: it is TextReporterOptions
type _Default = import('provino/reporters').DefaultReporterOptions
// @ts-expect-error no Style alias: it is TextStyle
type _Style = import('provino/reporters').Style
// @ts-expect-error the environment variables are EnvVars, not Environment
type _Environment = import('provino/reporters').Environment
