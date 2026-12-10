import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

vi.mock('../store', () => ({ persisted: <T extends object>(_: string, defaults: T) => reactive(defaults) }))
vi.useFakeTimers()
const { WALKTHROUGH, coach, currentMark, did, endWalkthrough, input, nextStep, offerWalkthrough, replayWalkthrough, watchHesitation } = await import('./coach')

describe('walkthrough', () => {
  it('shows once per version, step by step, and again when asked', () => {
    offerWalkthrough()
    expect(currentMark()).toBe(WALKTHROUGH[0])
    WALKTHROUGH.forEach(() => nextStep())
    expect(currentMark()).toBeNull()
    offerWalkthrough()
    expect(coach.step).toBe(-1)
    replayWalkthrough()
    offerWalkthrough()
    expect(coach.step).toBe(0)
    endWalkthrough()
  })
})

describe('hesitation hints', () => {
  let stop = () => {}
  afterEach(() => stop())
  const hesitate = () => { input(); vi.advanceTimersByTime(7000); return coach.hint?.target }

  it('stay quiet out of the player turn', () => {
    stop = watchHesitation(() => false)
    expect(hesitate()).toBeUndefined()
  })

  it('hint what was never done, once each, dismissed by any input', () => {
    stop = watchHesitation(() => true)
    expect(hesitate()).toBe('move')
    input()
    expect(coach.hint).toBeNull()
    did('weapon')
    expect(hesitate()).toBe('aim') // weapon done; fire waits for aiming
    expect(hesitate()).toBe('field') // pan
    did('aim')
    expect(hesitate()).toBe('fire')
    expect(hesitate()).toBeUndefined() // all hinted
  })
})
