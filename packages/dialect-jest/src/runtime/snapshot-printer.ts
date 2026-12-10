// The Jest dialect's snapshot printer (T7.10): Jest 30.5.2's `serialize` and its plugin order over
// `pretty-format` 30.5.1, and the words of its failed snapshot matchers. The pieces come from
// `jest-snapshot` (`plugins.ts`, `utils.ts` `serialize`, `index.ts`'s messages); Provino does
// not import `jest-snapshot` at runtime (T7.12's ban), so what it needs is here and in `vendor/`.

import { getType, isPrimitive } from '@jest/get-type'
import type { SnapshotMessageInfo, SnapshotMessages, SnapshotPrinter } from '@provino/types'
import { format, type OptionsReceived, type Plugin, plugins } from 'pretty-format'
import {
  BOLD_WEIGHT,
  jestDiff,
  matcherHint,
  printDiffOrStringify,
  RECEIVED_COLOR,
} from './vendor/jest-expect/lazy-jest-packages.ts'
import jestMockSerializer from './vendor/jest-snapshot/mockSerializer.ts'

const {
  DOMCollection,
  DOMElement,
  Immutable,
  ReactElement,
  ReactTestComponent,
  AsymmetricMatcher,
} = plugins

/**
 * Jest's built-in plugins, in its order (`plugins.ts` L9-L22). A serializer added by a project or
 * a test goes in front of them.
 */
const BUILT_IN: readonly Plugin[] = [
  ReactTestComponent,
  ReactElement,
  DOMElement,
  DOMCollection,
  Immutable,
  jestMockSerializer,
  AsymmetricMatcher,
]

/** `escapeRegex`, `indent` and `printFunctionName` as `serialize` (`utils.ts` L56-L72) sets them. */
const SERIALIZE_DEFAULTS = { escapeRegex: true, indent: 2, printFunctionName: false } as const

const NOT_WRITTEN =
  'New snapshot was not written. The update flag must be explicitly passed to write a new snapshot.\n\n' +
  'This is likely because this test is run in a continuous integration (CI) environment in which snapshots are not written by default.'

/** `@jest/snapshot-utils`' `escapeBacktickString`. */
const escapeBacktickString = (text: string): string => text.replaceAll(/`|\\|\${/g, '\\$&')

/** `Snapshot name: \`<test name>: <hint> <count>\``, with the hint in bold weight (index.ts L56-L68). */
function snapshotName(info: SnapshotMessageInfo): string {
  const { currentTestName, hint, count } = info
  const hasNames = currentTestName.length > 0
  const hasHint = hint.length > 0
  return `Snapshot name: \`${hasNames ? escapeBacktickString(currentTestName) : ''}${
    hasNames && hasHint ? ': ' : ''
  }${hasHint ? BOLD_WEIGHT(escapeBacktickString(hint)) : ''} ${count}\``
}

function hintOf(info: SnapshotMessageInfo, updatable: boolean): string {
  const properties = typeof info.properties === 'object'
  const secondArgument = info.hint.length > 0 ? 'hint' : info.isInline ? 'snapshot' : undefined
  return matcherHint(
    info.matcherName,
    undefined,
    properties ? 'properties' : (secondArgument ?? ''),
    {
      ...(properties && secondArgument !== undefined ? { secondArgument } : {}),
      ...(updatable ? { receivedColor: RECEIVED_COLOR.bold } : {}),
    },
  )
}

// provino: Jest's `printSnapshotAndReceived` and `printPropertiesAndReceived` (printSnapshot.ts)
// are not vendored. A snapshot's diff is `jest-diff`'s, labelled `Snapshot` and `Received` as
// theirs is, without their colouring of the changed parts; properties use `printDiffOrStringify`.
// DIVERGENCES lists it; the corpus compares `.snap` bytes and exit codes, not this text.
/**
 * `printSnapshotAndReceived`'s first branch (printSnapshot.ts L261-L291): a one-line string
 * against a one-line string snapshot in pretty-format's default form is two labelled lines, not a
 * diff (B23d B1, `snapshot/inline-ci`). The labels are the same width, so no padding; the changed
 * parts are not coloured.
 */
function oneLineStrings(info: SnapshotMessageInfo): string | undefined {
  const a = info.expected ?? ''
  const b = info.actual
  if (
    typeof info.received !== 'string' ||
    a.length < 2 ||
    !a.startsWith('"') ||
    !a.endsWith('"') ||
    b !== format(info.received) ||
    a.includes('\n') ||
    b.includes('\n')
  ) {
    return undefined
  }
  return `Snapshot: ${a}\nReceived: ${b}`
}

/** `printSnapshotAndReceived`'s `MAX_DIFF_STRING_LENGTH` (printSnapshot.ts L236). */
const MAX_DIFF_STRING_LENGTH = 20_000

/** `isLineDiffable` (printSnapshot.ts L128-L156): whether the received value is diffed by lines. */
function isLineDiffable(received: unknown): boolean {
  const receivedType = getType(received)
  if (isPrimitive(received)) return typeof received === 'string'
  if (receivedType === 'date' || receivedType === 'function' || receivedType === 'regexp') {
    return false
  }
  if (received instanceof Error) return false
  return !(
    receivedType === 'object' &&
    typeof (received as { asymmetricMatch?: unknown }).asymmetricMatch === 'function'
  )
}

/** `deserializeString` (utils.ts L83-L84): the quotes off, `\"` and `\\` unescaped. */
const deserializeString = (stringified: string): string =>
  stringified.slice(1, -1).replaceAll(/\\("|\\)/g, '$1')

/**
 * `printSnapshotAndReceived` (printSnapshot.ts L238-L355), the text and not the colours: the diff
 * header carries the change counts, a multi-line string that is pretty-format's default form is
 * diffed as unquoted lines, and an empty first or last changed line shows `↵`. Left out: the
 * dedented comparison for a serializer that ignores `indent` (it needs the value serialized
 * again at indent 0, which the printer isn't asked for), so such a diff is the plain line diff.
 */
function snapshotAndReceived(info: SnapshotMessageInfo): string {
  const options = {
    aAnnotation: 'Snapshot',
    bAnnotation: 'Received',
    emptyFirstOrLastLinePlaceholder: '↵', // U+21B5
    expand: info.expand,
    includeChangeCounts: true,
  }
  const { diffLinesUnified, diffStringsUnified } = jestDiff()
  let a = info.expected ?? ''
  let b = info.actual
  const { received } = info
  if (typeof received === 'string') {
    const oneLine = oneLineStrings(info)
    if (oneLine !== undefined) return oneLine
    if (a.length >= 2 && a.startsWith('"') && a.endsWith('"') && b === format(received)) {
      // The snapshot looks like the default serialization of a string, and so does the received
      // one: both are multi-line here, so they are shown unquoted.
      a = deserializeString(a)
      b = received
    }
    return a.length <= MAX_DIFF_STRING_LENGTH && b.length <= MAX_DIFF_STRING_LENGTH
      ? diffStringsUnified(a, b, options)
      : diffLinesUnified(a.split('\n'), b.split('\n'), options)
  }
  if (isLineDiffable(received)) return diffLinesUnified(a.split('\n'), b.split('\n'), options)
  return `Snapshot: ${a}\nReceived: ${b}`
}

const messages: SnapshotMessages = {
  mismatch(info): string {
    const difference = snapshotAndReceived(info)
    return `${hintOf(info, true)}\n\n${snapshotName(info)}\n\n${difference}`
  },
  notWritten(info): string {
    const received = `Received:${info.actual.includes('\n') ? '\n' : ' '}${RECEIVED_COLOR.bold(info.actual)}`
    return `${hintOf(info, true)}\n\n${snapshotName(info)}\n\n${NOT_WRITTEN}\n\n${received}`
  },
  propertiesMismatch(info): string {
    const difference = printDiffOrStringify(
      info.properties,
      info.received,
      'Expected properties',
      'Received value',
      info.expand,
    )
    return `${hintOf(info, false)}\n\n${snapshotName(info)}\n\n${difference}`
  },
  // jest-snapshot 30.5.2 `State.ts` L174-L176: a plain `Error`, so it prints without a class name.
  noInlineFrame: (): Error => new Error("Jest: Couldn't infer stack frame for inline snapshot."),
}

const printer: SnapshotPrinter = {
  serialize(value, options): string {
    return format(value, {
      ...SERIALIZE_DEFAULTS,
      plugins: [...options.plugins, ...BUILT_IN] as OptionsReceived['plugins'],
      ...options.format,
    } as OptionsReceived)
  },
  messages,
}

/**
 * The Jest dialect's snapshot printer: what `jestPolicy.snapshot.printer` loads. The worker builds
 * it once.
 * @public
 */
export function jestSnapshotPrinter(): SnapshotPrinter {
  return printer
}
