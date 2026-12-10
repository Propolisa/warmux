import { describe, expect, it, vi } from 'vitest'
import { Axis, DEAD_ZONE, PERIOD, SLOW, deflection, level, split } from './axis'

const phases = Array.from({ length: 20 }, (_, i) => i / 20)
/** Average speed over a period. */
const speed = (d: number, options: Parameters<typeof level>[1]) => phases.reduce((s, p) => s + level(d, options, p), 0) / phases.length

describe('deflection', () => {
  it('ignores the dead zone and reaches 1 at full travel', () => {
    expect(deflection(DEAD_ZONE * 0.9, 0)).toEqual([0, 0])
    expect(deflection(1, 0)[0]).toBeCloseTo(1)
    expect(deflection(0, -2)[1]).toBeCloseTo(-1) // clamped
    const [x, y] = deflection(0.5, 0.5)
    expect(x).toBeCloseTo(y) // keeps the direction
  })
  it('one stick: drops the weak component', () => {
    expect(split([0.8, 0.2])).toEqual([0.8, 0])
    expect(split([0.1, -0.9])).toEqual([0, -0.9])
    expect(split([0.6, 0.5])).toEqual([0.6, 0.5])
  })
})

describe('level', () => {
  const walk = { slow: true }
  it('small deflection: the slow action only; full: the normal one only', () => {
    expect(phases.every((p) => level(0.01, walk, p) === SLOW)).toBe(true)
    expect(phases.every((p) => level(1, walk, p) === 1)).toBe(true)
    expect(phases.every((p) => level(0, walk, p) === 0)).toBe(true)
  })
  it('grows with the deflection in between, by duty cycle', () => {
    const speeds = [0.3, 0.5, 0.7, 0.85].map((d) => speed(d, walk))
    speeds.reduce((a, b) => (expect(b).toBeGreaterThan(a), b), SLOW)
    expect(speed(0.5, walk)).toBeCloseTo(SLOW + (1 - SLOW) * 0.25, 1)
  })
  it('below the slow speed (fine aim), pulses the slow action', () => {
    expect(speed(0.01, { slow: true, min: 0.04 })).toBeCloseTo(0.04, 2)
  })
  it('on/off axes (camera) are on whenever pushed', () => {
    expect(speed(0.2, {})).toBe(1)
  })
})

describe('Axis', () => {
  it('presses the new action before releasing the old one, and releases on stop', () => {
    const sent: string[] = []
    vi.stubGlobal('requestAnimationFrame', () => 0)
    const axis = new Axis(['move_left', 'move_right'], { slow: true }, (a, p) => sent.push(`${p ? '+' : '-'}${a}`))
    axis.set(0.05)
    axis.tick(0)
    axis.set(-1)
    axis.tick(PERIOD / 2)
    axis.stop()
    expect(sent).toEqual(['+move_right_slowly', '+move_left', '-move_right_slowly', '-move_left'])
  })
})

describe('walking and aiming at once', () => {
  it('each axis always holds one of its own actions, the other untouched', () => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    const held = new Set<string>()
    const log: string[] = []
    const send = (a: string, p: boolean) => { log.push(`${p ? '+' : '-'}${a}`); if (p) held.add(a); else held.delete(a) }
    const walk = new Axis(['move_left', 'move_right'], { slow: true }, send)
    const aim = new Axis(['down', 'up'], { slow: true, min: 0.04 }, send)
    walk.set(0.5)
    aim.set(0.6)
    for (let now = 0; now < 3 * PERIOD; now += 16) {
      walk.tick(now)
      aim.tick(now)
      expect([...held].filter((a) => a.startsWith('move_right')).length, `walk at ${now}`).toBe(1)
      expect([...held].filter((a) => a.startsWith('up')).length, `aim at ${now}`).toBe(1)
    }
    // Both alternate their slow and normal actions (proportional speed).
    expect(log).toEqual(expect.arrayContaining(['+move_right', '+move_right_slowly', '+up', '+up_slowly']))
    walk.stop()
    aim.stop()
    expect(held.size).toBe(0)
  })
})
