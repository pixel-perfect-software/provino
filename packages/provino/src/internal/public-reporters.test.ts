import { neutralPolicy } from '@provino/policy'
import { NEUTRAL_REPORT } from '@provino/reporters'
import { describe, expect, it } from 'provino'
import {
  agentReporter,
  defaultReporter,
  dotReporter,
  githubActionsReporter,
  junitReporter,
  verboseReporter,
} from '../reporters.ts'

describe('provino/reporters builds its reporters with the neutral report slice', () => {
  it("NEUTRAL_REPORT is the neutral policy's report slice", () => {
    expect(NEUTRAL_REPORT).toEqual(neutralPolicy.report)
  })

  it('each built-in takes the public options alone', () => {
    const stream = { write: (_chunk: string) => true }
    const names = [
      defaultReporter({ stream, color: false }),
      verboseReporter({ stream }),
      dotReporter({ stream, columns: 40 }),
      agentReporter({ stream }),
      githubActionsReporter({ stream }),
      junitReporter({ stream }),
    ].map((reporter) => reporter.name)
    expect(names).toEqual(['default', 'verbose', 'dot', 'agent', 'github-actions', 'junit'])
  })
})
