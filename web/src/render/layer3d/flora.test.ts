import { describe, expect, it } from 'vitest'
import { profileField } from './pillow'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { FLORA, PALM, Surface, bush, frondChains, palm, placeFlora, reach, rock, tallness, tuft } from './flora'
import { breakOff } from './flora-fall'
import { STEP, WALL, type Falling, type Ground, type World } from './physics'
import { verlet } from './verlet'
import { Skirt, placeFront } from './skirt'
import { stream } from './script'

// Hills: a sine crest over a flat bottom, as a mask.
function hills(width = 1200, height = 500) {
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = y > 220 + 90 * Math.sin(x / 110) ? 1 : 0
  return { width, height, data }
}

describe('flora placement', () => {
  const mask = hills(), surface = new Surface(profileField(mask), { halfDepth: 75, round: 112.5, seed: 7 })
  const parts = palm(7), r = { palm: reach(parts.base, parts.top), grass: reach(tuft(7)) }
  const grow = (seed: number, density = 1) => placeFlora(surface, FLORA.island!, seed, density, r, PALM.height)

  it('is the same for the same seed, another for another', () => {
    expect(grow(7)).toEqual(grow(7))
    expect(grow(8)).not.toEqual(grow(7))
  })

  it('grows on crests facing up, wholly behind the play plane', () => {
    const { palms, grass } = grow(7)
    expect(palms.length).toBeGreaterThan(0)
    expect(grass.length).toBeGreaterThan(20)
    for (const p of [...palms, ...grass]) {
      expect(surface.inward(p.x, p.y)[1]).toBeGreaterThanOrEqual(FLORA.island!.up)
      // its nearest point: the root's depth less its reach, squashed
      const extent = palms.includes(p) ? r.palm : r.grass
      expect(p.z - p.squash * p.scale * extent).toBeGreaterThanOrEqual(0)
    }
    for (const a of palms) for (const b of palms) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(FLORA.island!.palms.spacing)
  })

  it('thins the grass with the density', () => {
    expect(grow(7, 0.5).grass.length).toBeLessThan(0.75 * grow(7).grass.length)
  })
})

describe('scene script randomness', () => {
  it('is a stream of the seed and keys alone', () => {
    const a = stream(3, ['palms', 1]), b = stream(3, ['palms', 1]), c = stream(3, ['palms', 2])
    const xs = [a(), a(), a()]
    expect([b(), b(), b()]).toEqual(xs)
    expect(c()).not.toEqual(xs[0])
    for (const x of xs) expect(x >= 0 && x < 1).toBe(true)
  })
})

describe('flora in front of the plane', () => {
  const mask = hills(1600, 900), surface = new Surface(profileField(mask), { halfDepth: 75, round: 112.5, seed: 7 })
  const front = FLORA.island!.front!, size = (...g: ReturnType<typeof tuft>[]): [number, number] => [tallness(...g), reach(...g)]
  const sizes = { grass: size(tuft(7)), bush: size(bush(7)), rock: size(rock(7)) }
  const grow = (seed: number, density = 1) => { const skirt = new Skirt(surface, front, seed, density); return { skirt, placed: placeFront(skirt, front, seed, density, sizes, { grass: 1, bush: 1 }) } }
  const skyline = (x: number) => { let y = 0; while (y < mask.height && !mask.data[y * mask.width + Math.round(x)]) y++; return y }

  it('is the same for the same seed', () => {
    expect(grow(7).placed).toEqual(grow(7).placed)
    expect(Array.from(grow(7).skirt.z)).toEqual(Array.from(grow(7).skirt.z))
  })

  it('roots on the skirt, nearer than the plane, the tops below the skyline', () => {
    const { skirt, placed } = grow(7), all = [...placed.grass, ...placed.bushes, ...placed.rocks]
    expect(skirt.mounds.length).toBeGreaterThan(0)
    expect(placed.bushes.length + placed.rocks.length).toBeGreaterThan(0)
    for (const p of all) {
      expect(skirt.depth(p.x, p.y)).toBeLessThan(0)
      const [tall] = placed.rocks.includes(p) ? sizes.rock : placed.bushes.includes(p) ? sizes.bush : sizes.grass
      expect(p.y - tall * p.scale).toBeGreaterThan(skyline(p.x))
    }
  })

  it('thins with the density', () => {
    const n = (d: number) => [1, 2, 3, 4, 5, 6, 7].reduce((sum, seed) => { const { placed } = grow(seed, d); return sum + placed.grass.length + placed.bushes.length + placed.rocks.length }, 0)
    expect(n(0.5)).toBeLessThan(n(1))
  })
})

describe('a palm falling apart (the verlet solver)', () => {
  const flat = 300, ground: Ground = { width: 2000, height: 1000, depth: 155, top: () => flat, solid: (_x, y) => y >= flat }
  const p = { x: 1000, y: flat, z: 40, yaw: 0, scale: 1.4, lean: 0, squash: 0.5, phase: 0, variant: 0 }
  const shape = Matrix.Scaling(p.scale, p.scale, p.scale * p.squash).multiply(Matrix.Translation(p.x, p.y, p.z))
  const fall = (detail: 'high' | 'medium', cut = -1) => {
    const strength = stream(7, ['strength']), { wreck } = breakOff(p, shape, frondChains(7), () => strength())
    const world = verlet(detail, [wreck], ground)
    return { wreck, world, falling: world.fall(0, wreck, { cut, v: Vector3.Zero(), spin: 0, com: new Vector3(p.x, p.y - 200, p.z) }) }
  }
  const centres = (falling: Falling, n: number) => [...Array(n).keys()].map((k) => { const m = new Matrix(); falling.pose(k, m); return m.getTranslation() })
  const settle = (world: World, seconds = 10) => { for (let n = 0; n < seconds * 60; n++) world.advance(STEP) }

  it('torn out, comes to rest on the ground, behind the wall, its fronds on it too', () => {
    for (const detail of ['high', 'medium'] as const) {
      const { wreck, world, falling } = fall(detail)
      settle(world)
      expect(falling.speed()).toBeLessThan(20)
      for (const c of centres(falling, wreck.segments.length)) {
        expect(c.y).toBeLessThan(flat)
        expect(c.y).toBeGreaterThan(flat - 40)
        expect(c.z).toBeGreaterThanOrEqual(WALL)
      }
      const chain = [0, 1, 2, 3].map(() => new Vector3()), side = new Vector3()
      wreck.fronds.forEach((_, f) => {
        falling.frond(f, chain, side)
        for (const q of chain) { expect(q.y).toBeLessThanOrEqual(flat + 0.5); expect(q.z).toBeGreaterThanOrEqual(WALL) }
      })
    }
  })

  it('cut, its stump stays standing on its root', () => {
    const { wreck, world, falling } = fall('medium', 2)
    settle(world)
    centres(falling, 3).forEach((c, k) => expect(Vector3.Distance(c, wreck.segments[k].at)).toBeLessThan(0.4 * wreck.segments[k].length * (k + 1)))
    expect(centres(falling, wreck.segments.length).at(-1)!.y).toBeGreaterThan(flat - 60) // (its top fallen)
  })

  it('breaks apart in a blast, its segments scattered', () => {
    const { wreck, world, falling } = fall('high')
    world.advance(STEP)
    const mid = wreck.segments[5].at
    falling.push(mid.x - 30, mid.y, 300, 900)
    settle(world)
    const c = centres(falling, wreck.segments.length)
    const gaps = c.slice(1).filter((q, k) => Vector3.Distance(q, c[k]) > 1.5 * wreck.segments[k].length)
    expect(gaps.length).toBeGreaterThan(0)
  })
})
