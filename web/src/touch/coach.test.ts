import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

vi.mock('../store', () => ({ persisted: <T extends object>(_: string, defaults: T) => reactive(defaults) }))
vi.mock('../i18n', () => ({ t: (msgid: string) => msgid }))
vi.useFakeTimers()
const { coach, currentMark, did, endWalkthrough, input, nextStep, offerWalkthrough, padWalkthrough, replayWalkthrough, touchWalkthrough, watchHesitation } = await import('./coach')

describe('walkthrough', () => {
  it('shows once per version, step by step, and again when asked', () => {
    offerWalkthrough()
    expect(currentMark()).toEqual(touchWalkthrough()[0])
    touchWalkthrough().forEach(() => nextStep())
    expect(currentMark()).toBeNull()
    offerWalkthrough()
    expect(coach.step).toBe(-1)
    replayWalkthrough()
    offerWalkthrough()
    expect(coach.step).toBe(0)
    endWalkthrough()
  })
})

describe('controller walkthrough', () => {
  it('names buttons, for one or two sticks, and is seen apart from the touch one', () => {
    coach.pad = true
    offerWalkthrough()
    expect(currentMark()).toMatchObject({ target: 'pad', glyphs: ['LS'] })
    expect(padWalkthrough(true).map((m) => m.glyphs?.[0]).slice(0, 2)).toEqual(['LS', 'RS'])
    expect(padWalkthrough(false).some((m) => m.glyphs?.includes('RS') && m.caption === 'Look around, center the camera')).toBe(true)
    endWalkthrough()
    offerWalkthrough()
    expect(coach.step).toBe(-1)
    coach.pad = false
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
    coach.pad = true // with a controller: its button instead
    expect(hesitate()).toBe('pad') // pan
    expect(coach.hint?.glyphs).toEqual(['RS'])
    coach.pad = false
    did('aim')
    expect(hesitate()).toBe('aim') // fire: on the aim stick too
    expect(coach.hint?.caption).toContain('let go to fire')
    expect(hesitate()).toBeUndefined() // all hinted
  })
})
