import { describe, expect, it } from 'vitest'
import { profileField } from './pillow'
import { FLORA, PALM, Surface, palm, placeFlora, reach, tuft } from './flora'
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
