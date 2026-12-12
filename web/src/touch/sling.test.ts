import { describe, expect, it } from 'vitest'
import { DEAD, REACH, draw, flight } from './sling'

const RANGE = [-90, 60] as const

describe('slingshot', () => {
  it('aims opposite to the pull, facing that way, drawn by its length', () => {
    const level = draw(REACH, 0, RANGE, 1)! // pulled right: shoots left, level, full draw
    expect(level).toMatchObject({ facing: -1, power: 1 })
    expect(level.angle).toBeCloseTo(0)
    const d = draw(-30, 30, RANGE, -1)! // down and left: up and right
    expect(d.facing).toBe(1)
    expect(d.angle).toBeCloseTo(-45)
    expect(d.power).toBeCloseTo((Math.hypot(30, 30) - DEAD) / (REACH - DEAD))
  })

  it('keeps within the weapon, the facing when pulled straight, nothing in the middle', () => {
    expect(draw(-40, -40, RANGE, 1)!.angle).toBeCloseTo(45) // downward, within 60
    expect(draw(-10, -60, RANGE, 1)!.angle).toBe(60) // clamped
    expect(draw(2, REACH, RANGE, -1)).toMatchObject({ facing: -1, power: 1 })
    expect(draw(DEAD / 2, 0, RANGE, 1)).toBeNull()
  })

  it('flies further with more power, straight when it does not charge', () => {
    const reach = (power: number) => flight({ angle: -45, facing: 1, power }, true).at(-1)![0]
    expect(reach(1)).toBeGreaterThan(reach(0.2))
    const line = flight({ angle: 0, facing: -1, power: 0 }, false)
    expect(line.every(([x, y]) => x < 0 && y === 0)).toBe(true)
  })
})
