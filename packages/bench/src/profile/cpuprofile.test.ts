import { expect, test } from 'provino'
import { BenchError } from '../errors.ts'
import { parseCpuProfile, sampleDurations, sampleTimes, stackOfNode } from './cpuprofile.ts'

const frame = (functionName: string, url = '') => ({
  functionName,
  url,
  lineNumber: 0,
  columnNumber: 0,
})

function profileText(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    nodes: [
      { id: 1, callFrame: frame('(root)'), children: [2] },
      { id: 2, callFrame: frame('main', 'file:///a.js'), children: [3] },
      { id: 3, callFrame: frame('leaf', 'file:///b.js') },
    ],
    startTime: 1000,
    endTime: 1600,
    samples: [2, 3, 3],
    timeDeltas: [100, 200, 100],
    ...overrides,
  })
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    return error instanceof BenchError ? error.code : String(error)
  }
  return undefined
}

test('a minimal profile parses, with stacks from the leaf to the root', () => {
  const profile = parseCpuProfile(profileText(), 'a.cpuprofile')
  expect(profile.samples).toEqual([2, 3, 3])
  expect(stackOfNode(profile, 3).map((entry) => entry.functionName)).toEqual([
    'leaf',
    'main',
    '(root)',
  ])
  expect(stackOfNode(profile, 2).map((entry) => entry.functionName)).toEqual(['main', '(root)'])
})

test('sample times come from the time deltas, and each sample lasts until the next', () => {
  const profile = parseCpuProfile(profileText(), 'a.cpuprofile')
  expect([...sampleTimes(profile)]).toEqual([1100, 1300, 1400])
  // The last sample stands for the time to endTime; together they cover the span after the first delta.
  expect([...sampleDurations(profile)]).toEqual([200, 100, 200])
})

test('a broken file is BENCH_PROFILE_INVALID and names the file', () => {
  for (const text of [
    'not json',
    '[]',
    profileText({ nodes: [] }),
    profileText({ endTime: 10 }),
    profileText({ samples: [9], timeDeltas: [1] }),
    profileText({ timeDeltas: [1] }),
    profileText({ samples: 'x' }),
    profileText({
      nodes: [
        { id: 1, callFrame: frame('(root)'), children: [2, 2] },
        { id: 2, callFrame: frame('x') },
      ],
      samples: [],
      timeDeltas: [],
    }),
    profileText({ nodes: [{ id: 1, callFrame: { url: '' } }], samples: [], timeDeltas: [] }),
  ]) {
    expect(
      codeOf(() => parseCpuProfile(text, 'broken.cpuprofile')),
      text,
    ).toBe('BENCH_PROFILE_INVALID')
  }
  expect(() => parseCpuProfile('nope', 'broken.cpuprofile')).toThrow(/broken\.cpuprofile/)
})
