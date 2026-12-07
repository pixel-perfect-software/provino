declare const __log: (line: string) => void
declare const __block: () => unknown
declare const __into: (block: unknown, register: () => void) => void

// Under jest.retryTimes, a test that registers on its first attempt and fails is retried after the
// block's tests, the joined ones included; a joined test that fails is retried too.
jest.retryTimes(1)
let attempts = 0
let joinedAttempts = 0
describe('retried', () => {
  const retried = __block()
  it('registers then fails once', () => {
    attempts += 1
    __log(`test retried > registers then fails once (attempt ${attempts})`)
    if (attempts === 1) {
      __into(retried, () => {
        it('joined fails once', () => {
          joinedAttempts += 1
          __log(`test retried > joined fails once (attempt ${joinedAttempts})`)
          if (joinedAttempts === 1) throw new Error('joined fails once')
        })
      })
      throw new Error('fails once')
    }
  })
  it('declared after', () => __log('test retried > declared after'))
})
