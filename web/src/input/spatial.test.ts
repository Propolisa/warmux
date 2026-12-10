import { describe, expect, it } from 'vitest'
import { pick, type Box } from './spatial'

const box = (left: number, top: number, w = 10, h = 10): Box => ({ left, top, right: left + w, bottom: top + h })

describe('pick', () => {
  // A 3×2 grid of buttons, a wide OK button below.
  const grid = [box(0, 0), box(20, 0), box(40, 0), box(0, 20), box(20, 20), box(40, 20), box(0, 40, 50)]
  it('moves to the neighbour in line', () => {
    expect(pick(grid[0], 'right', grid)).toBe(1)
    expect(pick(grid[1], 'down', grid)).toBe(4)
    expect(pick(grid[5], 'left', grid)).toBe(4)
    expect(pick(grid[4], 'up', grid)).toBe(1)
  })
  it('prefers what is in line over what is off to the side', () => {
    expect(pick(box(20, 0), 'down', [box(45, 12), box(20, 30)])).toBe(1)
  })
  it('reaches wide controls, and nothing past the edge', () => {
    expect(pick(grid[5], 'down', grid)).toBe(6)
    expect(pick(grid[2], 'right', grid)).toBe(-1)
    expect(pick(grid[0], 'up', grid)).toBe(-1)
  })
})
