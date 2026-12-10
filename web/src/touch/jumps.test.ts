import { describe, expect, it } from 'vitest'
import { BOX, DEFAULT_JUMPS, jumpArcs } from './jumps'

const points = (d: string) => d.slice(1).split('Q').flatMap((p) => p.trim().split(' ')).map(Number)

describe('jump arcs', () => {
  const arcs = jumpArcs(DEFAULT_JUMPS)
  const shape = (a: keyof typeof arcs) => {
    const [x0, y0, , cy, x2, y2] = points(arcs[a].d)
    return { reach: x2 - x0, height: y0 - (y0 + 2 * cy + y2) / 4, x0, y0, x2, y2 } // apex: the curve at t = ½
  }

  it('lands at takeoff height: forward the jump, backward the back jump', () => {
    for (const a of ['jump', 'high_jump', 'back_jump'] as const) expect(shape(a).y2).toBe(shape(a).y0)
    expect(shape('jump').reach).toBeGreaterThan(0)
    expect(shape('high_jump').reach).toBeGreaterThan(0)
    expect(shape('back_jump').reach).toBeLessThan(0)
  })

  it('keeps the engine\'s proportions: long and low, tall and narrow', () => {
    const [jump, high, back] = (['jump', 'high_jump', 'back_jump'] as const).map(shape)
    expect(jump.reach).toBeGreaterThan(jump.height * 2) // 60°: reach = 4 × height / tan 60°
    expect(high.height).toBeGreaterThan(high.reach * 1.2) // 80°: reach = 4 × height / tan 80°
    expect(high.height).toBeGreaterThan(back.height) // one scale for the three
    expect(back.height).toBeGreaterThan(jump.height)
  })

  it('fits the box, centred', () => {
    for (const a of ['jump', 'high_jump', 'back_jump'] as const) {
      const { x0, x2, y0, height } = shape(a)
      expect((x0 + x2) / 2).toBeCloseTo(BOX / 2, 0)
      expect(y0 - height / 2).toBeCloseTo(BOX / 2, 0)
      for (const n of [x0, x2, y0, y0 - height]) expect(n >= 0 && n <= BOX).toBe(true)
    }
  })
})
