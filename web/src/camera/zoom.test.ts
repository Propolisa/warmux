import { describe, expect, it } from 'vitest'
import { ease, newZoom, peek, pinch, PINCH_PX, setRange, SMOOTHING_MS, toFrame, WHEEL_NOTCH, wheelFactor, zoomBy, type Zoom } from './zoom'

const ranged = (min = 0.3, max = 2): Zoom => { const z = newZoom(); setRange(z, min, max, 1); return z }

describe('zoom target', () => {
  it('stops at the range ends, and a reversed gesture acts at once', () => {
    const z = ranged()
    zoomBy(z, 0.1)
    expect(z.target).toBe(0.3) // the whole map in view
    zoomBy(z, 1.5)
    expect(z.target).toBeCloseTo(0.45)
    zoomBy(z, 100)
    expect(z.target).toBe(2)
  })
  it('follows the engine while idle, and eases into a smaller range', () => {
    const z = ranged()
    setRange(z, 0.3, 2, 0.8) // e.g. a new game, or the engine clamped
    expect([z.shown, z.target]).toEqual([0.8, 0.8])
    zoomBy(z, 0.5)
    setRange(z, 0.5, 2, 0.8) // the screen turned while easing: the target is kept within
    expect(z.target).toBe(0.5)
    expect(z.shown).toBe(0.8)
  })
  it('steps by a notch per wheel click, follows a trackpad pinch', () => {
    expect(wheelFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeCloseTo(WHEEL_NOTCH)
    expect(wheelFactor({ deltaY: 3, deltaMode: 1, ctrlKey: false })).toBeCloseTo(WHEEL_NOTCH ** -1.2)
    expect(wheelFactor({ deltaY: PINCH_PX * Math.log(2), deltaMode: 0, ctrlKey: true })).toBeCloseTo(0.5)
  })
  it('peeks toward the whole map as a trigger is pressed', () => {
    const z = ranged(0.25)
    peek(z, 1, 0.5)
    expect(z.target).toBeCloseTo(0.5) // half way, in scale
    peek(z, 1, 1)
    expect(z.target).toBeCloseTo(0.25)
    peek(z, 1, 0)
    expect(z.target).toBe(1)
  })
})

describe('zoom easing', () => {
  it('closes the gap by e per time constant, whatever the frame rate', () => {
    const at60 = ranged(), at30 = ranged()
    zoomBy(at60, 2)
    zoomBy(at30, 2)
    for (let i = 0; i < 6; i++) ease(at60, 1000 / 60)
    for (let i = 0; i < 3; i++) ease(at30, 1000 / 30)
    expect(at60.shown).toBeCloseTo(at30.shown, 10)
    const z = ranged()
    zoomBy(z, 2)
    ease(z, SMOOTHING_MS)
    expect(Math.log(z.target / z.shown)).toBeCloseTo(Math.log(2) / Math.E)
  })
  it('moves monotonically, never past the target, and settles exactly', () => {
    const z = ranged()
    zoomBy(z, 0.1) // to the range's end: comes to rest there, no bounce
    let previous = z.shown, frames = 0
    while (ease(z, 16)) {
      expect(z.shown).toBeLessThan(previous)
      expect(z.shown).toBeGreaterThanOrEqual(z.target)
      previous = z.shown
      frames++
    }
    expect(z.shown).toBe(0.3)
    expect(frames).toBeLessThan(40) // well under a second
    expect(ease(z, 16)).toBe(false)
  })
})

describe('zoom anchor', () => {
  it('turns page points into frame pixels', () => {
    const view = { scale: 2, left: 10, top: 4 } // 2 CSS px per frame pixel, the frame's origin on the page
    expect(toFrame(10, 4, view)).toEqual([0, 0])
    expect(toFrame(110, 54, view)).toEqual([50, 25])
  })
  it("anchors a pinch at the fingers' midpoint", () => {
    expect(pinch({ clientX: 0, clientY: 0 }, { clientX: 30, clientY: 40 })).toEqual({ x: 15, y: 20, distance: 50 })
  })
})
