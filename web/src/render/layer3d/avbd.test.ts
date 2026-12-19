import { describe, expect, it } from 'vitest'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { frondChains } from './flora'
import { breakOff } from './flora-fall'
import { STEP, WALL, type Falling, type Ground, type World } from './physics'
import { stream } from './script'
import { createAvbd, heightfield } from './avbd'

// AVBD's world on its CPU pipeline (no WebGPU here): the same scene the GPU steps.

/** A slope (down to the right, ~14°, as narrow as the CPU's speed asks) with holes dug in it: the tops as the flora's ground gives them. */
function slope() {
  const holes: { x: number; y: number; r: number }[] = []
  const surface = (x: number) => 300 + 0.25 * (x - 110)
  const solid = (x: number, y: number) => y >= surface(x) && holes.every((h) => Math.hypot(x - h.x, y - h.y) >= h.r)
  const top = (x: number) => {
    let y = surface(x)
    for (let again = true; again;) { // (below each hole the column passes through)
      again = false
      for (const h of holes) {
        const dx = x - h.x
        if (Math.abs(dx) >= h.r) continue
        const half = Math.sqrt(h.r * h.r - dx * dx)
        if (y >= h.y - half && y < h.y + half) { y = h.y + half; again = true }
      }
    }
    return y
  }
  const ground: Ground = { width: 320, height: 1000, depth: 155, top: (x) => top(x), solid: (x, y) => solid(x, y) }
  return { ground, surface, top, dig: (x: number, y: number, r: number) => holes.push({ x, y, r }) }
}

const palmAt = (x: number, y: number, scale: number) => ({ x, y, z: 30, yaw: 0, scale, lean: 0, squash: 0.5, phase: 0, variant: 0 })
function standing(x: number, y: number, scale: number) {
  const p = palmAt(x, y, scale), shape = Matrix.Scaling(p.scale, p.scale, p.scale * p.squash).multiply(Matrix.Translation(p.x, p.y, p.z))
  const strength = stream(7, ['strength'])
  return breakOff(p, shape, frondChains(7), () => strength()).wreck
}
const centres = (falling: Falling, n: number) => [...Array(n).keys()].map((k) => { const m = new Matrix(); falling.pose(k, m); return m.getTranslation() })
/** `seconds` of steps, letting each read back land (the CPU's are promises too). */
async function settle(world: World, seconds: number) {
  for (let n = 0; n < seconds * 60; n++) {
    world.advance(STEP)
    await new Promise((ok) => setTimeout(ok, 0))
  }
}

describe('the AVBD ground', () => {
  it('is the surface as drawn: the tops, every cell, across the depth', () => {
    const { ground, surface } = slope(), field = heightfield(ground, 62)
    expect(field.columns).toBe(Math.ceil(320 / 8) + 1)
    for (const i of [0, 10, 25, 40]) expect(-field.heights[2 * field.columns + i] * 100).toBeCloseTo(surface(Math.min(320, i * 8)), 3)
  })

  it('lays a dug cell\'s patch on what is left, its top face through its corners', () => {
    const { ground, top, dig } = slope(), field = heightfield(ground, 62)
    expect(field.lower(20, 1)).toBeUndefined() // (nothing dug yet)
    dig(164, 315, 30)
    const plane = field.lower(20, 1)!
    expect(plane).toBeTruthy()
    // The box's centre, 20 px under the surface along its normal: its top face's centre at the corners' mean top.
    const [x, y, z, w] = plane.rotation, n = new Vector3(2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x))
    const face = new Vector3(...plane.position).add(n.scale(0.2)).scale(100)
    expect(face.x).toBeCloseTo(164, 0)
    expect(-face.y).toBeCloseTo((top(160) + top(168)) / 2, 0)
    expect(face.z).toBeGreaterThan(WALL)
  })

  it('a palm thrown down rests on the slope as drawn, then drops into a hole dug under it', { timeout: 120_000 }, async () => {
    const { ground, top, dig } = slope(), wreck = standing(110, 300, 0.8)
    const avbd = await createAvbd('cpu'), world = avbd.world([wreck], ground)
    const falling = world.fall(0, wreck, { cut: -1, v: new Vector3(60, -60, 0), spin: 1.5, com: new Vector3(110, 240, 30) })
    await settle(world, 1.5)
    let lying = centres(falling, wreck.segments.length)
    for (const c of lying.slice(0, -1)) { // (the trunk, lying on the sand: its radius above it, never in it)
      expect(c.y - top(c.x)).toBeLessThan(0)
      expect(c.y - top(c.x)).toBeGreaterThan(-14)
    }
    // A hole under it, wider than it (it bridges a narrower one, stiff): it drops into it, onto what is left.
    const mid = lying[5], before = mid.y
    dig(mid.x, top(mid.x) + 10, 75)
    world.dig(mid.x, top(mid.x) + 10, 75)
    await settle(world, 1.5)
    lying = centres(falling, wreck.segments.length)
    expect(Math.max(...lying.map((c) => c.y))).toBeGreaterThan(before + 15)
    for (const c of lying) expect(c.y - top(c.x)).toBeLessThan(1)
    world.dispose(); avbd.dispose()
  })
})
