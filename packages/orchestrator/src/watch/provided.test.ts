import { describe, expect, it } from 'provino'
import { changedProvided } from './provided.ts'

describe('changedProvided', () => {
  it('names only the projects whose own values changed, config values included', () => {
    const booted = new Map<string, Buffer>()
    expect(
      changedProvided(
        booted,
        new Map([
          ['a', { key: 1 }],
          ['b', { key: 1 }],
        ]),
      ),
    ).toEqual(new Set())
    // Both projects give `key`: a change in one is seen though a merged record would hide it.
    expect(
      changedProvided(
        booted,
        new Map([
          ['a', { key: 1 }],
          ['b', { key: 2 }],
        ]),
      ),
    ).toEqual(new Set(['b']))
    expect(changedProvided(booted, new Map([['a', { key: 1, fromConfig: 'x' }]]))).toEqual(
      new Set(['a']),
    )
  })

  it('keeps what a project booted with when a run leaves it out', () => {
    const booted = new Map<string, Buffer>()
    changedProvided(booted, new Map([['a', { round: 1 }]]))
    expect(changedProvided(booted, new Map([['b', { round: 1 }]]))).toEqual(new Set())
    expect(changedProvided(booted, new Map([['a', { round: 1 }]]))).toEqual(new Set())
    expect(changedProvided(booted, new Map([['a', { round: 2 }]]))).toEqual(new Set(['a']))
  })
})
