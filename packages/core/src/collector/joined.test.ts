// A test or hook registered while the file runs, into a suite the file's environment names
// (`RunFileOptions.registrationTarget`): the suite must be the running file's, not started or still
// running its children (a test joining a running suite runs after the children it has); it
// is asked only where a registration is refused today, and the new test is finished as `finalize`
// finishes one (id, `dupIndex`, location, focus, the name filter) and reported with `tasks-added`.
import assert from 'node:assert/strict'
import type { LifecycleListener, LifecycleRef, ShuffleFactory } from '@provino/types'
import { describe, test } from 'provino'
import { eventsOf, runScript, type Script } from '../internal/test-support.ts'

/**
 * A lifecycle listener that keeps each suite's ref by name, and a `registrationTarget` that names
 * the suite `aim` points at while it is set (as a helper that edits its runner's state does).
 */
function environment(): {
  readonly lifecycle: LifecycleListener
  readonly registrationTarget: () => LifecycleRef | undefined
  readonly refs: Map<string, LifecycleRef>
  aim: LifecycleRef | undefined
  asked: number
} {
  const refs = new Map<string, LifecycleRef>()
  const env = {
    refs,
    aim: undefined as LifecycleRef | undefined,
    asked: 0,
    lifecycle: (event: Parameters<LifecycleListener>[0]) => {
      if (event.type === 'file-setup') refs.set('file', event.root)
      if (event.type === 'define-suite-start') refs.set(event.ref.name, event.ref)
    },
    registrationTarget: () => {
      env.asked++
      return env.aim
    },
  }
  return env
}

describe("a registration a running file's environment places", () => {
  test('a test and hooks registered inside a running test join an unstarted suite and run there', async () => {
    const env = environment()
    const trace: string[] = []
    const run = await runScript(
      (api, step) => {
        api.describe('outer', () => {
          api.test('registers', () => {
            step('registers')
            env.aim = env.refs.get('later')
            try {
              api.beforeEach(() => step('beforeEach joined'))
              api.test('joined', () => step('joined'))
              api.afterEach(() => step('afterEach joined'))
            } finally {
              env.aim = undefined
            }
          })
          api.describe('later', () => {
            api.test('placeholder', () => step('placeholder'))
          })
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    trace.push(...run.trace)
    assert.deepEqual(trace, [
      'registers',
      'beforeEach joined',
      'placeholder',
      'afterEach joined',
      'beforeEach joined',
      'joined',
      'afterEach joined',
    ])
    assert.deepEqual(run.states, {
      'outer > registers': 'pass',
      'outer > later > placeholder': 'pass',
      'outer > later > joined': 'pass',
    })
    const added = eventsOf(run.events, 'tasks-added')
    assert.equal(added.length, 1, 'one event for the one test; hooks have no task')
    const [task] = added[0]?.tasks ?? []
    const later = run.tasks.find((node) => node.type === 'suite' && node.name === 'later')
    assert.ok(task !== undefined && later !== undefined)
    assert.equal(task.type, 'test')
    assert.equal(task.parentId, later.id)
    assert.equal(task.id, `${later.id}_1`)
    assert.equal(task.type === 'test' ? task.fullName.join(' > ') : '', 'outer > later > joined')
    // The event comes while the registering test runs, before any event of the suite it joined.
    const at = run.events.indexOf(added[0] as (typeof run.events)[number])
    const laterStart = run.events.findIndex(
      (event) => event.type === 'suite-start' && event.id === later.id,
    )
    assert.ok(at >= 0 && at < laterStart)
  })

  test('registration during collection never asks the environment', async () => {
    const env = environment()
    await runScript(
      (api) => {
        api.describe('a', () => {
          api.test('t', () => {})
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.equal(env.asked, 0)
  })

  test('with no suite named, a test inside a running test is refused as before', async () => {
    const env = environment()
    const run = await runScript(
      (api) => {
        api.describe('outer', () => {
          api.test('registers', () => {
            api.test('nested', () => {})
          })
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.equal(env.asked, 1)
    assert.equal(run.states['outer > registers'], 'fail')
    assert.match(
      run.errors['outer > registers']?.[0] ?? '',
      /cannot be called inside a running test/,
    )
    assert.equal(eventsOf(run.events, 'tasks-added').length, 0)
  })

  for (const [name, aim] of [['the file root', 'file']] as const) {
    test(`${name} is refused`, async () => {
      const env = environment()
      const run = await runScript(
        (api) => {
          api.describe('outer', () => {
            api.test('registers', () => {
              env.aim = env.refs.get(aim)
              try {
                api.test('nested', () => {})
              } finally {
                env.aim = undefined
              }
            })
            api.describe('later', () => {
              api.test('placeholder', () => {})
            })
          })
        },
        {},
        { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
      )
      assert.ok(env.refs.has(aim))
      assert.equal(run.states['outer > registers'], 'fail')
      assert.equal(eventsOf(run.events, 'tasks-added').length, 0)
    })
  }

  /** Registers `register` into the suite `env` names as `name`, while it is set. */
  const into = (env: ReturnType<typeof environment>, name: string, register: () => void): void => {
    env.aim = env.refs.get(name)
    try {
      register()
    } finally {
      env.aim = undefined
    }
  }

  test("a test joins its own running suite and runs after the suite's other children, with its each-hooks", async () => {
    const env = environment()
    const run = await runScript(
      (api, step) => {
        api.describe('outer', () => {
          api.describe('own', () => {
            api.test('registers', () => {
              step('registers')
              into(env, 'own', () => {
                api.beforeEach(() => step('beforeEach joined'))
                api.test('joined', () => {
                  step('joined')
                  into(env, 'own', () =>
                    api.test('joined by joined', () => step('joined by joined')),
                  )
                })
              })
            })
            api.test('declared after', () => step('declared after'))
          })
          api.test('outer after', () => step('outer after'))
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.deepEqual(run.trace, [
      'registers',
      'beforeEach joined',
      'declared after',
      'beforeEach joined',
      'joined',
      'beforeEach joined',
      'joined by joined',
      'outer after',
    ])
    assert.equal(run.states['outer > own > joined'], 'pass')
    assert.equal(run.states['outer > own > joined by joined'], 'pass')
    assert.equal(eventsOf(run.events, 'tasks-added').length, 2)
  })

  test('a test joins a running ancestor suite and runs after the child that is running', async () => {
    const env = environment()
    const run = await runScript(
      (api, step) => {
        api.describe('outer', () => {
          api.describe('inner', () => {
            api.test('registers', () => {
              step('registers')
              into(env, 'outer', () => api.test('joined', () => step('joined')))
            })
            api.test('inner after', () => step('inner after'))
          })
          api.test('outer after', () => step('outer after'))
          api.afterAll(() => step('afterAll outer'))
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.deepEqual(run.trace, [
      'registers',
      'inner after',
      'outer after',
      'joined',
      'afterAll outer',
    ])
    assert.equal(run.states['outer > joined'], 'pass')
  })

  test('a beforeAll or afterAll that joins a running suite never runs: its suite read them as it started', async () => {
    const env = environment()
    const run = await runScript(
      (api, step) => {
        api.describe('own', () => {
          api.test('registers', () => {
            into(env, 'own', () => {
              api.beforeAll(() => step('beforeAll joined'))
              api.afterAll(() => step('afterAll joined'))
            })
          })
          api.test('after', () => step('after'))
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.deepEqual(run.trace, ['after'])
    assert.equal(run.states['own > registers'], 'pass')
  })

  test('a suite whose children have all run takes no registration', async () => {
    const env = environment()
    const run = await runScript(
      (api, step) => {
        api.describe('first', () => {
          api.test('ran', () => step('ran'))
        })
        api.describe('second', () => {
          api.test('registers', () => {
            into(env, 'first', () => api.test('joined', () => step('joined')))
          })
          api.test('after', () => step('after'))
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.deepEqual(run.trace, ['ran', 'after'])
    assert.equal(run.states['second > registers'], 'fail')
    assert.match(
      run.errors['second > registers']?.[0] ?? '',
      /cannot be called inside a running test/,
    )
    assert.equal(eventsOf(run.events, 'tasks-added').length, 0)
  })

  test('a describe inside a running test never joins its running suite', async () => {
    const env = environment()
    const run = await runScript(
      (api) => {
        api.describe('own', () => {
          api.test('registers', () => {
            into(env, 'own', () => api.describe('nested', () => api.test('t', () => {})))
          })
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.equal(run.states['own > registers'], 'fail')
    assert.equal(eventsOf(run.events, 'tasks-added').length, 0)
  })

  test('a concurrent test that joins after a hoisted concurrent group runs on its own, after the rest', async () => {
    const env = environment()
    const run = await runScript(
      (api, step) => {
        api.describe('group', () => {
          api.test.concurrent('first', async () => {
            step('first')
            into(env, 'group', () => api.test('joined plain', () => step('joined plain')))
          })
          api.test('sequential', () => {
            step('sequential')
            into(env, 'group', () =>
              api.test.concurrent('joined concurrent', async () => step('joined concurrent')),
            )
          })
        })
      },
      { concurrency: { grouping: 'hoist-to-first' } },
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.deepEqual(run.trace, ['first', 'sequential', 'joined plain', 'joined concurrent'])
    assert.equal(run.states['group > joined concurrent'], 'pass')
  })

  test('a joined .only focuses the file: tests with no mode of their own that have not run are skipped', async () => {
    const env = environment()
    const run = await runScript(
      (api, step) => {
        api.describe('focused', () => {
          api.test('registers', () => {
            step('registers')
            into(env, 'focused', () => {
              api.test.only('joined only', () => step('joined only'))
              api.test('joined plain', () => step('joined plain'))
            })
          })
          api.test('declared after', () => step('declared after'))
          api.test.only('declared only', () => step('declared only'))
        })
        api.describe('elsewhere', () => {
          api.test('runs later', () => step('runs later'))
        })
      },
      { focus: { scope: 'file' } },
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    // `declared only` focused the file at collection, so `registers` never ran: nothing joined.
    assert.deepEqual(run.trace, ['declared only'])

    const second = environment()
    const late = await runScript(
      (api, step) => {
        api.describe('focused', () => {
          api.test('registers', () => {
            step('registers')
            into(second, 'focused', () => {
              api.test.only('joined only', () => step('joined only'))
              api.test('joined plain', () => step('joined plain'))
            })
          })
          api.test('declared after', () => step('declared after'))
        })
        api.describe('elsewhere', () => {
          api.test('runs later', () => step('runs later'))
        })
      },
      { focus: { scope: 'file' } },
      { lifecycle: second.lifecycle, registrationTarget: second.registrationTarget },
    )
    assert.deepEqual(late.trace, ['registers', 'joined only'])
    assert.equal(late.states['focused > registers'], 'pass')
    for (const name of [
      'focused > declared after',
      'focused > joined plain',
      'elsewhere > runs later',
    ]) {
      assert.equal(late.states[name], 'skip', name)
      assert.equal(late.results[name]?.skipReason, 'only-filter', name)
    }
  })

  test("a test takes its suite's each-hooks as it starts: one a running test or hook adds waits for the next test", async () => {
    const env = environment()
    let registered = false
    const run = await runScript(
      (api, step) => {
        api.describe('block', () => {
          api.afterEach(() => step('afterEach declared'))
          api.beforeEach(() => {
            step('beforeEach declared')
            if (registered) return
            registered = true
            into(env, 'block', () => api.beforeEach(() => step('beforeEach added')))
          })
          api.test('registers', () => {
            step('registers')
            into(env, 'block', () => {
              api.afterEach(() => step('afterEach added'))
              api.test('joined', () => step('joined'))
            })
          })
          api.test('later', () => step('later'))
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    // The neutral policy runs a level's `afterEach` hooks last first.
    assert.deepEqual(run.trace, [
      'beforeEach declared',
      'registers',
      'afterEach declared',
      'beforeEach declared',
      'beforeEach added',
      'later',
      'afterEach added',
      'afterEach declared',
      'beforeEach declared',
      'beforeEach added',
      'joined',
      'afterEach added',
      'afterEach declared',
    ])
  })

  test("a shuffled suite's reported order holds a test that joined it while it ran, last", async () => {
    const env = environment()
    const reverse: ShuffleFactory = () => (items) => items.reverse()
    const run = await runScript(
      (api, step) => {
        api.describe('shuffled', () => {
          api.test('first', () => step('first'))
          api.test('registers', () => {
            step('registers')
            into(env, 'shuffled', () => api.test('joined', () => step('joined')))
          })
        })
      },
      { shuffle: reverse },
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget, shuffleSeed: 1 },
    )
    assert.deepEqual(run.trace, ['registers', 'first', 'joined'])
    const ids = new Map(
      [...run.tasks, ...eventsOf(run.events, 'tasks-added').flatMap((event) => event.tasks)].map(
        (task) => [task.id, task.name],
      ),
    )
    const order = run.suites.shuffled?.childOrder?.map((id) => ids.get(id) ?? id)
    assert.deepEqual(order, ['registers', 'first', 'joined'])
  })

  test('a retry still waiting when a joined .only focuses the file is skipped', async () => {
    const env = environment()
    let attempts = 0
    const run = await runScript(
      (api, step, runtime) => {
        runtime.setDefaultRetry({ count: 1, delay: 0, timing: 'deferred' })
        api.describe('retried', () => {
          api.test('fails once', () => {
            attempts += 1
            step(`fails once ${attempts}`)
            if (attempts === 1) throw new Error('fails once')
          })
          api.test('registers', () => {
            into(env, 'retried', () => api.test.only('joined only', () => step('joined only')))
          })
        })
      },
      { focus: { scope: 'file' } },
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.deepEqual(run.trace, ['fails once 1', 'joined only'])
    assert.equal(run.states['retried > fails once'], 'skip')
    assert.equal(run.results['retried > fails once']?.skipReason, 'only-filter')
  })

  test("a ref that is not one of the file's suites is refused", async () => {
    const env = environment()
    const run = await runScript(
      (api) => {
        api.describe('outer', () => {
          api.test('registers', () => {
            env.aim = { type: 'suite', name: 'later' }
            try {
              api.test('nested', () => {})
            } finally {
              env.aim = undefined
            }
          })
          api.describe('later', () => {
            api.test('placeholder', () => {})
          })
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.equal(run.states['outer > registers'], 'fail')
    assert.equal(eventsOf(run.events, 'tasks-added').length, 0)
  })

  test('a registration after collection outside a test (a beforeAll) joins too', async () => {
    const env = environment()
    const run = await runScript(
      (api, step) => {
        api.describe('outer', () => {
          api.beforeAll(() => {
            env.aim = env.refs.get('later')
            try {
              api.test('joined', () => step('joined'))
            } finally {
              env.aim = undefined
            }
          })
          api.describe('later', () => {
            api.test('placeholder', () => step('placeholder'))
          })
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.deepEqual(run.trace, ['placeholder', 'joined'])
    assert.equal(run.states['outer > later > joined'], 'pass')
    assert.equal(run.file.errors.length, 0)
  })

  test('a joined test with the name of one before it takes the next dupIndex', async () => {
    const env = environment()
    const run = await runScript(
      (api) => {
        api.describe('outer', () => {
          api.test('registers', () => {
            env.aim = env.refs.get('later')
            try {
              api.test('placeholder', () => {})
            } finally {
              env.aim = undefined
            }
          })
          api.describe('later', () => {
            api.test('placeholder', () => {})
          })
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    const [task] = eventsOf(run.events, 'tasks-added')[0]?.tasks ?? []
    assert.equal(task?.type === 'test' ? task.dupIndex : -1, 1)
  })

  test('joined tests of one name, from two running tests, count on from the collected one', async () => {
    const env = environment()
    const register = (api: Parameters<Script>[0]): void => {
      env.aim = env.refs.get('later')
      try {
        api.test('placeholder', () => {})
      } finally {
        env.aim = undefined
      }
    }
    const run = await runScript(
      (api) => {
        api.describe('outer', () => {
          api.test('first', () => register(api))
          api.test('second', () => register(api))
          api.describe('later', () => {
            api.test('placeholder', () => {})
          })
        })
      },
      {},
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    const joined = eventsOf(run.events, 'tasks-added').flatMap((event) => event.tasks)
    assert.deepEqual(
      joined.map((task) => (task.type === 'test' ? task.dupIndex : -1)),
      [1, 2],
    )
  })

  test('the name filter and file-wide focus apply to a joined test', async () => {
    const register: Script = (api) => {
      api.describe('outer', () => {
        api.test('registers', () => {
          env.aim = env.refs.get('later')
          try {
            api.test('joined', () => {})
            api.test.only('joined only', () => {})
          } finally {
            env.aim = undefined
          }
        })
        api.describe('later', () => {
          api.test('placeholder', () => {})
        })
      })
    }
    let env = environment()
    const filtered = await runScript(
      register,
      {},
      {
        lifecycle: env.lifecycle,
        registrationTarget: env.registrationTarget,
        testNamePattern: /registers|placeholder/,
      },
    )
    assert.equal(filtered.states['outer > later > joined'], 'skip')
    assert.equal(filtered.results['outer > later > joined']?.skipReason, 'name-filter')

    env = environment()
    const focused = await runScript(
      (api) => {
        api.test.only('focused', () => {})
        api.describe('outer', () => {
          api.test.only('registers', () => {
            env.aim = env.refs.get('later')
            try {
              api.test('joined', () => {})
              api.test.only('joined only', () => {})
            } finally {
              env.aim = undefined
            }
          })
          api.describe('later', () => {
            api.test('placeholder', () => {})
          })
        })
      },
      { focus: { scope: 'file' } },
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.equal(focused.states['outer > later > joined'], 'skip')
    assert.equal(focused.results['outer > later > joined']?.skipReason, 'only-filter')
    assert.equal(focused.states['outer > later > joined only'], 'pass')
  })

  test('the name filter skips a joined todo it does not match', async () => {
    const env = environment()
    const run = await runScript(
      (api) => {
        api.describe('outer', () => {
          api.test('registers', () => {
            env.aim = env.refs.get('later')
            try {
              api.test.todo('joined todo')
            } finally {
              env.aim = undefined
            }
          })
          api.describe('later', () => {
            api.test('placeholder', () => {})
          })
        })
      },
      {},
      {
        lifecycle: env.lifecycle,
        registrationTarget: env.registrationTarget,
        testNamePattern: /registers|placeholder/,
      },
    )
    assert.equal(run.states['outer > later > joined todo'], 'skip')
    assert.equal(run.results['outer > later > joined todo']?.skipReason, 'name-filter')
  })

  test('a suite skipped without running (a failed beforeAll above it) takes no registration', async () => {
    const env = environment()
    const run = await runScript(
      (api, step) => {
        api.describe('outer', () => {
          api.beforeAll(() => {
            throw new Error('setup fails')
          })
          api.afterAll(() => {
            env.aim = env.refs.get('later')
            try {
              api.test('joined', () => step('joined'))
            } finally {
              env.aim = undefined
            }
          })
          api.describe('later', () => {
            api.test('placeholder', () => step('placeholder'))
          })
        })
      },
      { hooks: { beforeAllError: 'skip-subtree' } },
      { lifecycle: env.lifecycle, registrationTarget: env.registrationTarget },
    )
    assert.deepEqual(run.trace, [])
    assert.equal(
      eventsOf(run.events, 'tasks-added').length,
      0,
      'nothing joins a suite already skipped',
    )
    assert.equal(run.states['outer > later > joined'], undefined)
  })

  test('anything but a function as registrationTarget fails the file before it loads', async () => {
    const run = await runScript(
      () => {},
      {},
      {
        registrationTarget: 'later' as unknown as () => undefined,
      },
    )
    assert.equal(run.file.state, 'fail')
    assert.match(run.file.errors[0]?.message ?? '', /registrationTarget/)
  })
})
