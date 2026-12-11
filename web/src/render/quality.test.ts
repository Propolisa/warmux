import { describe, expect, it } from 'vitest'
import { AUTO, AutoQuality, JUDGE_MS, MISS, MISS_SHARE, TARGET_FPS, fails, quality, type Quality, type Store } from './quality'

const memory = (): Store & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }
}
const budget = 1000 / TARGET_FPS
// A window of gameplay where `share` of the frames miss a refresh
const play = (auto: Quality, share: number, ms = JUDGE_MS) => {
  const changes = []
  for (let t = 0, i = 0; t < ms; i++) {
    const dt = i % 100 < share * 100 ? 2 * budget : budget
    t += dt
    const level = auto.frame(dt)
    if (level !== null) changes.push(level)
  }
  return changes
}

describe('Auto quality', () => {
  it('starts at the highest level the device runs', () => {
    expect(new AutoQuality(memory(), 'a', 60, 2).level).toBe(2)
    expect(new AutoQuality(memory(), 'a', 60, 1).level).toBe(1)
  })

  it('keeps a level that holds the frame rate, a hitch here and there included', () => {
    const auto = new AutoQuality(memory(), 'a', 60, 2)
    expect(play(auto, MISS_SHARE / 2, 3 * JUDGE_MS)).toEqual([])
    expect(auto.frame(10 * budget)).toBe(null) // one long frame
    expect(auto.level).toBe(2)
  })

  it('steps down one level per window of sustained misses, down to software', () => {
    const auto = new AutoQuality(memory(), 'a', 60, 2)
    expect(play(auto, 0.5, JUDGE_MS * 0.9)).toEqual([]) // not judged before the window is over
    expect(play(auto, 0.5, JUDGE_MS * 0.2)).toEqual([1])
    expect(play(auto, 0.5, 5 * JUDGE_MS)).toEqual([0])
    expect(auto.level).toBe(0)
  })

  it('judges against the display when it refreshes slower than the target', () => {
    const auto = new AutoQuality(memory(), 'a', 30, 2)
    for (let t = 0; t < JUDGE_MS; t += 1000 / 30) expect(auto.frame(1000 / 30)).toBe(null)
    expect(MISS * budget).toBeLessThan(1000 / 30) // these would miss at 60 Hz
  })

  it('steps down to Low when every frame is slow, however slow', () => {
    const auto = new AutoQuality(memory(), 'a', 60, 2)
    const levels = []
    for (let t = 0; t < 2 * JUDGE_MS; t += 400) { const l = auto.frame(400); if (l !== null) levels.push(l) }
    expect(levels).toEqual([1, 0])
  })

  it('ignores pauses', () => {
    const auto = new AutoQuality(memory(), 'a', 60, 2)
    for (let i = 0; i < 100; i++) expect(auto.frame(5000)).toBe(null)
    expect(auto.level).toBe(2)
  })

  it('keeps a level the player chose, whatever the frame rate and the outcomes kept', () => {
    const store = memory()
    play(new AutoQuality(store, 'a', 60, 2), 0.5)
    const chosen = quality(2, store, 'a', 60, 2)
    expect(chosen.level).toBe(2)
    expect(play(chosen, 1, 5 * JUDGE_MS)).toEqual([])
    expect(chosen.level).toBe(2)
    expect(quality(AUTO, store, 'a', 60, 2).level).toBe(1)
  })

  it('never starts again at a level that failed on this device, under the same conditions', () => {
    const store = memory()
    play(new AutoQuality(store, 'a', 60, 2), 0.5)
    expect(new AutoQuality(store, 'a', 60, 2).level).toBe(1)
    const passing = new AutoQuality(store, 'a', 60, 2)
    play(passing, 0, 3 * JUDGE_MS)
    expect(new AutoQuality(store, 'a', 60, 2).level).toBe(1) // passing lower levels does not lift it
    expect(new AutoQuality(store, 'b', 60, 2).level).toBe(2) // another screen, refresh rate or version: measured again
  })
})

describe('fails', () => {
  it('fails on more than one frame in ten missing a refresh, pauses aside', () => {
    const ok = Array(100).fill(budget)
    expect(fails(ok, budget)).toBe(false)
    expect(fails([...ok.slice(10), ...Array(10).fill(2 * budget), 5000], budget)).toBe(false)
    expect(fails([...ok.slice(11), ...Array(11).fill(2 * budget)], budget)).toBe(true)
  })
})
