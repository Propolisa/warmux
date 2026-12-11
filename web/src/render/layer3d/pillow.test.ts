import { describe, expect, it } from 'vitest'
import { border, rasterize, segments, simplify, type Mask } from './contour'
import { pillow } from './pillow'
import { sliceMismatch } from './slice'
import { readGlb, writeGlb } from './glb'

/** Blobs, a thin bar, a hole, a saddle and the image's edge: what generated grounds have. */
export function blobs(width = 240, height = 160): Mask {
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const e = ((x - 70) / 55) ** 2 + ((y - 70) / 40) ** 2 <= 1 && ((x - 70) / 15) ** 2 + ((y - 70) / 10) ** 2 > 1
    const bar = x >= 120 && x < 230 && y >= 30 && y < 36
    const ground = y > 130 + 10 * Math.sin(x / 13)
    const saddle = (x === 200 && y === 80) || (x === 201 && y === 81)
    data[y * width + x] = e || bar || ground || saddle ? 1 : 0
  }
  return { width, height, data }
}

describe('a mask lifted into a solid', () => {
  const mask = blobs()
  it("traces the mask's border exactly, simplified or not", () => {
    for (const tolerance of [0, 0.5, 1]) {
      const r = rasterize(segments(simplify(border(mask), tolerance)), mask.width, mask.height)
      expect(r.data.filter((v, i) => v !== mask.data[i]).length).toBe(0)
    }
  })
  it('is sliced at z = 0 to its mask, bit for bit, through its glb', () => {
    const mesh = pillow(mask, { halfDepth: 75, band: 8 })
    expect(sliceMismatch(mesh.positions, mesh.indices, mask)).toBe(0)
    const back = readGlb(writeGlb(mesh, null))
    expect(sliceMismatch(back.positions, back.indices, mask)).toBe(0)
    const z = mesh.positions.filter((_, i) => i % 3 === 2)
    expect(Math.min(...z)).toBeGreaterThanOrEqual(-75)
    expect(Math.max(...z)).toBeLessThanOrEqual(75)
  })
  it("is cut flat where it meets the image's edge, not rounded", () => {
    const width = 240, height = 160, data = new Uint8Array(width * height).map((_, i) => (i / width > 60 + 20 * Math.sin(i % width / 30) ? 1 : 0))
    const { positions: p, indices } = pillow({ width, height, data }, { halfDepth: 75 })
    const bottom: number[] = []
    for (let i = 0; i < p.length; i += 3) if (p[i + 1] === height && p[i] > 0 && p[i] < width) bottom.push(Math.abs(p[i + 2]))
    expect(bottom.length).toBeGreaterThan(2 * 240 / 16)
    expect(Math.min(...bottom)).toBe(75) // full depth: the ground goes on past the edge
    expect(sliceMismatch(p, indices, { width, height, data })).toBe(0)
  })
  it('is sliced to its mask for any blobs (random shapes, their chords and narrows)', () => {
    let seed = 1
    const random = () => ((seed = Math.imul(seed, 1103515245) + 12345 >>> 0) / 4294967296)
    for (let n = 0; n < 3; n++) {
      const width = 300, height = 200, data = new Uint8Array(width * height)
      const circles = Array.from({ length: 12 }, () => [random() * width, random() * height, 6 + random() * 30])
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
        data[y * width + x] = circles.some(([cx, cy, r]) => (x - cx) ** 2 + ((y - cy) * 1.7) ** 2 < r * r) ? 1 : 0
      const m = { width, height, data }
      const mesh = pillow(m, { halfDepth: 75, band: 8 })
      expect(sliceMismatch(mesh.positions, mesh.indices, m)).toBe(0)
    }
  })
  it('is the same mesh every time (every peer draws the same)', () => {
    const a = writeGlb(pillow(mask, { halfDepth: 75 }), null), b = writeGlb(pillow(blobs(), { halfDepth: 75 }), null)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })
})
