// The vector art (web/public/hd/world, when made: web/scripts/world-art.py)
// stands where the original image stood: each frame of each mesh covers the
// part of its cell the original's opaque pixels cover, so it lands where they
// did whatever the sprite's rotation, scale and flip.
import { describe, expect, it } from 'vitest'
import { RAMP, read, VERTEX_FLOATS } from './art'
import { withArt } from '../../scripts/art-files.mjs'

const TOLERANCE = 1.5 // px, an edge of the art's box from the original's
const members = withArt('body/')

describe.skipIf(!members.length)('vector art', () => {
  it.each(members.map((m) => [m.path, m] as const))('%s covers the original', (_, { mesh, alpha: image }) => {
    const art = read(mesh)
    const indices = art.indices
    for (const { box, runs } of art.frames) {
      // the original's opaque pixels in the cell
      const opaque = [Infinity, Infinity, -Infinity, -Infinity]
      for (let y = box[1]; y < box[3]; y++)
        for (let x = box[0]; x < box[2]; x++)
          if (image.at(x, y) >= 128) opaque.splice(0, 4, Math.min(opaque[0], x), Math.min(opaque[1], y), Math.max(opaque[2], x + 1), Math.max(opaque[3], y + 1))
      // the art's triangles of the frame that show (a picture, or a paint at least half opaque somewhere)
      const drawn = [Infinity, Infinity, -Infinity, -Infinity]
      const shows = (vertex: number) => {
        const o = vertex * VERTEX_FLOATS, row = art.vertices[o + 4]
        return art.vertices[o + 2] === 3 || art.ramps.subarray(row * RAMP * 4, (row + 1) * RAMP * 4).some((v, j) => j % 4 === 3 && v >= 128)
      }
      for (const { first, count } of runs)
        for (let k = first; k < first + count; k++) {
          if (!shows(indices[k - (k - first) % 3])) continue
          const x = art.vertices[indices[k] * VERTEX_FLOATS], y = art.vertices[indices[k] * VERTEX_FLOATS + 1]
          drawn.splice(0, 4, Math.min(drawn[0], x), Math.min(drawn[1], y), Math.max(drawn[2], x), Math.max(drawn[3], y))
        }
      expect(drawn[0] >= box[0] - 0.01 && drawn[1] >= box[1] - 0.01 && drawn[2] <= box[2] + 0.01 && drawn[3] <= box[3] + 0.01 || drawn[0] === Infinity, `${box}: inside its cell`).toBe(true)
      if (opaque[0] === Infinity) continue // nothing opaque: anything faint
      expect(drawn.map((v, j) => Math.abs(v - opaque[j]) <= TOLERANCE), `${box}: art ${drawn.map((v) => v.toFixed(1))}, original ${opaque}`).toEqual([true, true, true, true])
    }
  })
})
