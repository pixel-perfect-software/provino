// The public API of @provino/reporters.
import {
  AGENT_VARIABLES,
  agentReporter,
  createReporterBus,
  createStyle,
  type DetectOptions,
  defaultReporter,
  defineReporter,
  detectOutput,
  dotReporter,
  type EnvVars,
  type GitHubActionsReporterOptions,
  githubActionsReporter,
  type HostGitHubActionsReporterOptions,
  type HostJUnitReporterOptions,
  type HostNormalizedJsonReporterOptions,
  type HostTextReporterOptions,
  type JUnitReporterOptions,
  junitReporter,
  type NormalizedJsonReporterOptions,
  normalizedJsonReporter,
  type OutputEnvironment,
  type OutputStream,
  type ReporterBusHandle,
  type SummaryReporterOptions,
  summaryReporter,
  type TextReporterOptions,
  type TextSink,
  verboseReporter,
} from '@provino/reporters'
import type {
  Reporter,
  ReporterBus,
  ReporterEvents,
  ReportPolicy,
  RunEnvironment,
  SerializedError,
  TextStyle,
} from '@provino/types'
import { expectTypeOf } from 'expect-type'

// The bus is the contract's `ReporterBus`, plus what went wrong inside it.
expectTypeOf<ReporterBusHandle>().toExtend<ReporterBus>()
expectTypeOf<ReporterBusHandle['failures']>().toEqualTypeOf<() => readonly SerializedError[]>()
expectTypeOf(createReporterBus).toEqualTypeOf<
  (reporters?: readonly Reporter[]) => ReporterBusHandle
>()
expectTypeOf(createReporterBus()).toEqualTypeOf<ReporterBusHandle>()

// emit checks the event's name and arguments.
declare const bus: ReporterBusHandle
expectTypeOf(bus.emit('error', { name: 'Error', message: 'm' }, 'reporter')).toEqualTypeOf<
  Promise<void>
>()
expectTypeOf(bus.emit).parameter(0).toEqualTypeOf<keyof ReporterEvents>()

// defineReporter keeps the literal name and takes handlers typed from the events.
const mine = defineReporter({
  name: 'mine',
  'file:end': (result) => {
    expectTypeOf(result.state).toEqualTypeOf<'pass' | 'fail' | 'skip'>()
  },
  'task:end': (task, event) => {
    expectTypeOf(task.type).toEqualTypeOf<'suite' | 'test'>()
    expectTypeOf(event.type).toEqualTypeOf<'suite-end' | 'test-end'>()
  },
  error: (error, origin) => {
    expectTypeOf(error).toEqualTypeOf<SerializedError>()
    expectTypeOf(origin).toEqualTypeOf<'coordinator' | 'reporter' | 'globalSetup'>()
  },
  lastError: () => undefined,
})
expectTypeOf(mine.name).toEqualTypeOf<'mine'>()
createReporterBus([mine])

// The built-ins are reporters, named for what they are.
declare const sink: TextSink
declare const report: ReportPolicy
expectTypeOf(defaultReporter({ stream: sink, report })).toEqualTypeOf<Reporter>()
expectTypeOf(
  normalizedJsonReporter({ suite: 's', runner: 'r', runnerVersion: '1' }),
).toEqualTypeOf<Reporter>()
expectTypeOf<HostNormalizedJsonReporterOptions['env']>().toEqualTypeOf<RunEnvironment | undefined>()
expectTypeOf<HostNormalizedJsonReporterOptions['ci']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<HostNormalizedJsonReporterOptions['unhandledErrors']>().toEqualTypeOf<
  'fail-run' | 'ignore' | undefined
>()
// @ts-expect-error -- only the orchestrator's two policy values
normalizedJsonReporter({ suite: 's', runner: 'r', runnerVersion: '1', unhandledErrors: 'warn' })
expectTypeOf<NormalizedJsonReporterOptions['stream']>().toEqualTypeOf<TextSink | undefined>()
expectTypeOf<HostTextReporterOptions['report']>().toEqualTypeOf<ReportPolicy>()
// Anything with a `write` is a sink: process.stdout, a buffer, a stream that returns a promise.
const sinks: readonly TextSink[] = [
  process.stdout,
  { write: (chunk: string) => chunk.length },
  { write: async (_chunk: string) => {} },
]
void sinks

// @ts-expect-error a misspelled event name
defineReporter({ name: 'typo', 'file:finished': () => {} })
// @ts-expect-error the handler's arguments are the event's: a file result, not a string
defineReporter({ name: 'wrong-args', 'file:end': (result: string) => result })
// @ts-expect-error a reporter needs a name
defineReporter({ 'run:end': () => {} })
// @ts-expect-error a handler returns nothing, or a promise of nothing
defineReporter({ name: 'returns', 'run:end': () => 3 })
// @ts-expect-error lastError returns an error or nothing
defineReporter({ name: 'last', lastError: () => 'text' })
// @ts-expect-error not a reporter: it has no name
createReporterBus([{ 'run:end': () => {} }])
// @ts-expect-error not a reporter at all
createReporterBus(['default'])
// @ts-expect-error the bus takes reporters, not one reporter
createReporterBus(mine)
// @ts-expect-error add takes a reporter
bus.add('default')
// @ts-expect-error not an event
bus.emit('file:finished')
// @ts-expect-error an event's arguments are required
bus.emit('file:end')
// @ts-expect-error the origin of an error event is one of three
bus.emit('error', { name: 'Error', message: 'm' }, 'nowhere')
// @ts-expect-error the default reporter needs its report policy
defaultReporter({ stream: sink })
// @ts-expect-error the default reporter needs somewhere to write
defaultReporter({ report })
// @ts-expect-error a sink writes strings
defaultReporter({ stream: { write: (chunk: number) => chunk }, report })
// @ts-expect-error normalized-json needs the identity of the run
normalizedJsonReporter({ outputFile: 'run.json' })
// @ts-expect-error the output file is a path
normalizedJsonReporter({ suite: 's', runner: 'r', runnerVersion: '1', outputFile: 3 })
// @ts-expect-error the environment is a RunEnvironment, not a name
normalizedJsonReporter({ suite: 's', runner: 'r', runnerVersion: '1', env: 'node' })
// @ts-expect-error ci is the run's answer, a boolean, not the CI variable's text
normalizedJsonReporter({ suite: 's', runner: 'r', runnerVersion: '1', ci: 'true' })

// The text reporters share their options. A user's (`TextReporterOptions`) hold no policy slice and
// no dialect hook: those are the host's (`HostTextReporterOptions`), D235 and B31 item 11.
expectTypeOf<keyof TextReporterOptions>().toEqualTypeOf<
  'stream' | 'color' | 'live' | 'columns' | 'silent' | 'noStackTrace' | 'expand'
>()
expectTypeOf<HostTextReporterOptions>().toExtend<TextReporterOptions>()
expectTypeOf<TextReporterOptions['color']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<TextReporterOptions['live']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<TextReporterOptions['columns']>().toEqualTypeOf<number | undefined>()
expectTypeOf<TextReporterOptions['silent']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<TextReporterOptions['noStackTrace']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<TextReporterOptions['expand']>().toEqualTypeOf<boolean | undefined>()
for (const make of [verboseReporter, dotReporter, agentReporter]) {
  expectTypeOf(make({ stream: sink, report })).toEqualTypeOf<Reporter>()
}
// @ts-expect-error the text reporters need their report policy
verboseReporter({ stream: sink })
// @ts-expect-error color is a flag, not the FORCE_COLOR text
dotReporter({ stream: sink, report, color: 'always' })
// @ts-expect-error the British spelling is gone (D235: `color`, as `--color`)
dotReporter({ stream: sink, report, colour: true })
// @ts-expect-error the width is a number
agentReporter({ stream: sink, report, columns: '80' })

// One name for the normalized JSON reporter (D235): `jsonReporter`, `DefaultReporterOptions`, `Style`
// and `Environment` are gone.
expectTypeOf<typeof import('@provino/reporters')>().not.toHaveProperty('jsonReporter')
// @ts-expect-error no DefaultReporterOptions alias
type _Default = import('@provino/reporters').DefaultReporterOptions
// @ts-expect-error no Style alias: it is TextStyle
type _Style = import('@provino/reporters').Style
// @ts-expect-error the environment variables are EnvVars, not Environment
type _Environment = import('@provino/reporters').Environment

expectTypeOf<DetectOptions['env']>().toEqualTypeOf<EnvVars | undefined>()

// junit takes the report policy for its separator, and a file or a sink.
expectTypeOf(junitReporter({ report, outputFile: 'junit.xml' })).toEqualTypeOf<Reporter>()
expectTypeOf<JUnitReporterOptions['name']>().toEqualTypeOf<string | undefined>()
expectTypeOf<HostJUnitReporterOptions['now']>().toEqualTypeOf<(() => number) | undefined>()
expectTypeOf<HostJUnitReporterOptions['report']>().toEqualTypeOf<ReportPolicy>()
expectTypeOf<JUnitReporterOptions>().not.toHaveProperty('report')
expectTypeOf<JUnitReporterOptions>().not.toHaveProperty('now')
expectTypeOf<NormalizedJsonReporterOptions>().not.toHaveProperty('env')
// @ts-expect-error junit needs the report policy
junitReporter({ outputFile: 'junit.xml' })
// @ts-expect-error the output file is a path
junitReporter({ report, outputFile: 3 })

expectTypeOf(githubActionsReporter({ stream: sink, report })).toEqualTypeOf<Reporter>()
expectTypeOf<GitHubActionsReporterOptions['workspace']>().toEqualTypeOf<string | undefined>()
expectTypeOf<HostGitHubActionsReporterOptions['report']>().toEqualTypeOf<ReportPolicy>()
expectTypeOf<GitHubActionsReporterOptions>().not.toHaveProperty('report')
// @ts-expect-error github-actions needs somewhere to write
githubActionsReporter({ report })

// What detectOutput reads and gives back.
expectTypeOf(detectOutput()).toEqualTypeOf<OutputEnvironment>()
expectTypeOf(
  detectOutput({ env: { CI: 'true' }, stream: { isTTY: true, columns: 100 } }),
).toEqualTypeOf<OutputEnvironment>()
expectTypeOf<OutputEnvironment['agent']>().toEqualTypeOf<string | undefined>()
expectTypeOf<
  OutputEnvironment['color' | 'live' | 'tty' | 'ci' | 'githubActions']
>().toEqualTypeOf<boolean>()
expectTypeOf<OutputEnvironment['columns']>().toEqualTypeOf<number>()
expectTypeOf<DetectOptions['ci']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<DetectOptions['color']>().toEqualTypeOf<boolean | undefined>()
// @ts-expect-error the British spelling is gone (D235)
detectOutput({ colour: true })
// process.stdout is an OutputStream, so is a stand-in.
const streams: readonly OutputStream[] = [process.stdout, { isTTY: false }, {}]
void streams
expectTypeOf(AGENT_VARIABLES).toEqualTypeOf<
  readonly (readonly [agent: string, variable: string])[]
>()
// @ts-expect-error CI is the caller's answer, a boolean
detectOutput({ ci: 'true' })
// @ts-expect-error the environment holds text
detectOutput({ env: { CI: true } })
// @ts-expect-error a stream says whether it is a terminal with a boolean
detectOutput({ stream: { isTTY: 'yes' } })

// A style is a set of functions from text to text.
expectTypeOf(createStyle(true)).toEqualTypeOf<TextStyle>()
expectTypeOf(createStyle(false).red('x')).toEqualTypeOf<string>()
expectTypeOf<TextStyle['badge']>().parameter(1).toEqualTypeOf<'green' | 'red' | 'yellow'>()
// @ts-expect-error a badge has one of three colours
createStyle(true).badge('PASS', 'blue')

// The summary reporter takes the text reporters' options, and the dialect's text builders get the
// contract's style.
expectTypeOf(summaryReporter).parameter(0).toEqualTypeOf<SummaryReporterOptions>()
expectTypeOf<SummaryReporterOptions>().toEqualTypeOf<HostTextReporterOptions>()
expectTypeOf(summaryReporter).returns.toEqualTypeOf<Reporter>()
expectTypeOf<NonNullable<HostTextReporterOptions['closingLine']>>()
  .parameter(1)
  .toEqualTypeOf<TextStyle>()
// @ts-expect-error `summary` only turns the summary off
const summaryOn: HostTextReporterOptions['summary'] = true
// @ts-expect-error a failure text is built from the failed file, not a string
const wrongFailureText: HostTextReporterOptions['failureText'] = 'text'
void summaryOn
void wrongFailureText
