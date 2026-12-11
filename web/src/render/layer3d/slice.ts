// A model's cross-section at the play plane, and whether it is its mask.
import { rasterize, type Mask } from './contour'

/**
 * The cross-section at z = 0 of a closed triangle mesh, as segments (x0 y0
 * x1 y1 each). A vertex at z = 0 counts as behind (z = +0), so that a
 * surface touching the plane along an edge (a rounded part's border) gives
 * that edge once, and a sheet lying in it, nothing.
 */
export function sliceZ0(positions: ArrayLike<number>, indices: ArrayLike<number>): number[] {
  const out: number[] = []
  const behind = (v: number) => positions[3 * v + 2] >= 0
  for (let k = 0; k < indices.length; k += 3) {
    const t = [indices[k], indices[k + 1], indices[k + 2]]
    const n = t.filter(behind).length
    if (n === 0 || n === 3) continue
    const ends: number[] = []
    for (let j = 0; j < 3; j++) {
      const a = t[j], b = t[(j + 1) % 3]
      if (behind(a) === behind(b)) continue
      const za = positions[3 * a + 2], zb = positions[3 * b + 2], s = za / (za - zb)
      ends.push(positions[3 * a] + s * (positions[3 * b] - positions[3 * a]), positions[3 * a + 1] + s * (positions[3 * b + 1] - positions[3 * a + 1]))
    }
    if (ends[0] !== ends[2] || ends[1] !== ends[3]) out.push(...ends)
  }
  return out
}

/** The pixels of a `width` × `height` mask (offset by x, y) where a mesh's slice and the mask disagree. */
export function sliceMismatch(positions: ArrayLike<number>, indices: ArrayLike<number>, mask: Mask, x = 0, y = 0): number {
  const seg = sliceZ0(positions, indices).map((v, i) => v - (i & 1 ? y : x))
  const slice = rasterize(seg, mask.width, mask.height)
  let bad = 0
  for (let i = 0; i < mask.data.length; i++) if (slice.data[i] !== (mask.data[i] ? 1 : 0)) bad++
  return bad
}
