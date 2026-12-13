// A play-plane mask lifted into a solid with rounded sides: the points
// (x, y, z) whose distance inside the mask's border is at least g(|z|), g(0)
// = 0, its slice at z = 0 exactly the mask (contour.ts). Meshed as a
// constrained Delaunay triangulation of the border (simplified, still exact)
// and of rings of points at chosen insets, heights given by a quarter-circle
// profile, the back the front mirrored, both sharing the border's vertices.
//
// Only + − × ÷ and square roots (exact in IEEE arithmetic) and integer
// hashing: every browser builds the same mesh from the same mask.
import Delaunator from 'delaunator'
import Constrainautor from '@kninnug/constrainautor'
import { border, insideGrid, isolines, simplify, type Mask, type Ring } from './contour'
import { SCALE } from './digs'

export type MeshData = {
  /** x y z per vertex, in the mask's pixels; z away from the viewer (y down: a right-handed frame). */
  positions: Float32Array
  normals: Float32Array
  /** x, y over the texture's size: the ground's texture tiled from its origin, projected along z. */
  uvs: Float32Array
  /** Per vertex: its inset (pixels inside the border, where the border colour's band is), its part's share of the depth (−1: a flat wall). */
  insets: Float32Array
  indices: Uint32Array
}

export type PillowOptions = {
  /** The most a part reaches either side of the play plane (pixels): half its thickness. */
  halfDepth: number
  /** How far in from the border its sides round off to full depth (pixels); `halfDepth` for round sides. */
  round?: number
  /** Width of the border colour's band (an extra ring of points, for a crisp band). */
  band?: number
  /** Each connected part's share of `halfDepth` (0 … 1), from a key of its own (stable from the mask): 1 by default. */
  depthOf?: (key: number) => number
  /** The texture's size, for `uvs`. */
  texture?: [number, number]
  /** Simplification tolerance of the border, pixels. */
  tolerance?: number
}

// The profile's rings: cos of 0°, 7.5°, 15°, 22.5°, 30°, 45° … 90°, a quarter circle, denser where it is steep.
const COS = [1, 0.9914448613738104, 0.9659258262890683, 0.9238795325112867, 0.8660254037844387, 0.7071067811865476, 0.5, 0.25881904510252074, 0]
/** Plateau points' spacing, pixels: where the solid is at full depth and flat. */
const PLATEAU = 32

export function pillow(mask: Mask, options: PillowOptions): MeshData {
  const { halfDepth, round = halfDepth, band = 0, depthOf = () => 1, texture = [64, 64] } = options
  const inset = insetField(mask)
  const levels = [...new Set([band, ...COS.slice(0, -1).map((c) => round * (1 - c)), round].filter((l) => l > 0.5))].sort((a, b) => a - b)
  for (const tolerance of [options.tolerance ?? 0.5, 0.25, 0]) {
    try {
      return build(mask, inset, simplify(border(mask), tolerance, junctions(mask.width, mask.height)), levels, { halfDepth, round, depthOf, texture })
    } catch (err) {
      if (tolerance === 0) throw err // simplified rings that cross: again, closer to the border
    }
  }
  throw new Error('unreachable')
}

/** A field over the mask: at pixel centres, how far inside the border (pixels; blurred: its levels are smooth curves, not
 *  the pixels' steps), ≤ 0 outside; bilinear between. Beyond the image, as at its edge (cut there, not rounded), but past
 *  its closed edges (Mask), empty. */
type Inset = { at(x: number, y: number): number; sample(x: number, y: number): number }

const insets = new WeakMap<Mask, Inset>() // (the solid's and its profile field's: one mask, one field)
function insetField(mask: Mask): Inset {
  const known = insets.get(mask)
  if (known) return known
  const { width: w, height: h } = mask
  const d = smoothed(distanceToEmpty(mask), w, h)
  const at = (x: number, y: number) => d[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))] - 0.5
  const inset: Inset = {
    at,
    sample(px, py) {
      const fx = px - 0.5, fy = py - 0.5, x = Math.floor(fx), y = Math.floor(fy), tx = fx - x, ty = fy - y
      return (at(x, y) * (1 - tx) + at(x + 1, y) * tx) * (1 - ty) + (at(x, y + 1) * (1 - tx) + at(x + 1, y + 1) * tx) * ty
    },
  }
  insets.set(mask, inset)
  return inset
}

/** A field blurred (binomial 1 4 6 4 1, across then down, twice), its edges held. */
function smoothed(field: Float32Array, w: number, h: number): Float32Array {
  const t = new Float32Array(field.length)
  const pass = (from: Float32Array, to: Float32Array, n: number, stride: number, lines: number, step: number) => {
    for (let l = 0; l < lines; l++) {
      const o = l * step, last = (n - 1) * stride
      for (let i = 0, k = o; i < n; i++, k += stride) {
        const a = i > 1 ? k - 2 * stride : o, b = i > 0 ? k - stride : o
        const c = i < n - 1 ? k + stride : o + last, d = i < n - 2 ? k + 2 * stride : o + last
        to[k] = (from[a] + 4 * from[b] + 6 * from[k] + 4 * from[c] + from[d]) / 16
      }
    }
  }
  for (let k = 0; k < 2; k++) { pass(field, t, w, 1, h, w); pass(t, field, h, w, w, 1) }
  return field
}

/** Each solid pixel's distance to the nearest empty pixel's centre (beyond the image, only past its closed edges), else 0:
 *  exact Euclidean (Felzenszwalb). */
export function distanceToEmpty({ width: w, height: h, data, closed = 0 }: Mask): Float32Array {
  const INF = 1e20, W = w, H = h
  const g = new Float64Array(W * H)
  for (let i = 0; i < W * H; i++) g[i] = data[i] ? INF : 0
  const f = new Float64Array(Math.max(W, H)), out = new Float64Array(Math.max(W, H))
  const v = new Int32Array(Math.max(W, H)), z = new Float64Array(Math.max(W, H) + 1)
  const pass = (n: number, start: number, stride: number) => {
    for (let i = 0; i < n; i++) f[i] = g[start + i * stride]
    let k = 0
    v[0] = 0; z[0] = -INF; z[1] = INF
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
      while (s <= z[k]) { k--; s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]) }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF
    }
    k = 0
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++
      out[q] = (q - v[k]) * (q - v[k]) + f[v[k]]
    }
    for (let i = 0; i < n; i++) g[start + i * stride] = out[i]
  }
  for (let x = 0; x < W; x++) pass(H, x, W)
  for (let y = 0; y < H; y++) pass(W, y * W, 1)
  const d = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i - x) / w, past = Math.min(closed & 1 ? x + 1 : 1e6, closed & 2 ? w - x : 1e6, closed & 4 ? y + 1 : 1e6, closed & 8 ? h - y : 1e6)
    d[i] = data[i] ? Math.min(1e6, Math.sqrt(g[i]), past) : 0
  }
  return d
}

/** Points along a ring every `step` pixels (by length). */
function resample(ring: Ring, step: number): number[] {
  const out: number[] = []
  const n = ring.length >> 1
  let carry = 0
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n, ax = ring[2 * k], ay = ring[2 * k + 1], dx = ring[2 * j] - ax, dy = ring[2 * j + 1] - ay
    const l = Math.sqrt(dx * dx + dy * dy)
    for (; carry < l; carry += step) out.push(ax + (dx * carry) / l, ay + (dy * carry) / l)
    carry -= l
  }
  return out
}

type Build = Required<Pick<PillowOptions, 'halfDepth' | 'round' | 'depthOf' | 'texture'>>

/** Where a border point lies on the image's edge: bits 1 left, 2 right, 4 top, 8 bottom (0: not). */
const sides = (x: number, y: number, w: number, h: number) => (x === 0 ? 1 : 0) | (x === w ? 2 : 0) | (y === 0 ? 4 : 0) | (y === h ? 8 : 0)
/** Where a border point is cut by the image's edge: on it, but not one of the mask's closed edges (round there, as anywhere). */
const cut = (mask: Mask, x: number, y: number) => sides(x, y, mask.width, mask.height) & ~(mask.closed ?? 0)
/** The image's edge: at most this far between points along it, pixels (its cut follows the solid's depth). */
const EDGE_STEP = 16
/** The grid the rings' levels are found on, pixels (the field is smooth: finer finds the same curves, slower). */
const RING_GRID = 2

/** A border point is pinned where the border meets or leaves the image's edge, or turns its corner. */
export const junctions = (w: number, h: number) => (ring: Ring, k: number) => {
  const n = ring.length >> 1, on = (j: number) => sides(ring[2 * j], ring[2 * j + 1], w, h), here = on(k)
  return here !== 0 && (!(here & on((k + 1) % n)) || !(here & on((k + n - 1) % n)))
}

function build(mask: Mask, inset: Inset, rings: Ring[], levels: number[], o: Build): MeshData {
  const { width: w, height: h } = mask
  // Points: the border's (on the plane, or cut by the image's edge), the rings', the plateau's, and a frame round it all.
  const xy: number[] = [], depth: number[] = [], edge: number[] = [], ringEdges: [number, number][] = []
  for (const r of rings) {
    const first = xy.length >> 1, n = r.length >> 1
    for (let k = 0; k < n; k++) {
      const x = r[2 * k], y = r[2 * k + 1], x1 = r[(2 * k + 2) % (2 * n)], y1 = r[(2 * k + 3) % (2 * n)]
      const along = cut(mask, x, y) & cut(mask, x1, y1), dx = x1 - x, dy = y1 - y
      const steps = along ? Math.ceil(Math.sqrt(dx * dx + dy * dy) / EDGE_STEP) : 1
      for (let s = 0; s < steps; s++) {
        const px = x + (dx * s) / steps, py = y + (dy * s) / steps, on = cut(mask, px, py)
        xy.push(px, py); edge.push(on); depth.push(on ? Math.max(0.25, inset.sample(px, py)) : 0)
      }
    }
    const m = (xy.length >> 1) - first
    for (let k = 0; k < m; k++) ringEdges.push([first + k, first + (k + 1) % m])
  }
  const borderPoints = xy.length >> 1
  const interior = (x: number, y: number) => {
    const d = inset.sample(x, y)
    // not too near the border or the image's edge: no slivers
    if (d >= 1 && x >= 1 && y >= 1 && x <= w - 1 && y <= h - 1) { xy.push(x, y); depth.push(d) }
  }
  // The rings' points (not constraints: placed only) on the inset's levels, found every RING_GRID pixels.
  const cw = Math.ceil(w / RING_GRID), ch = Math.ceil(h / RING_GRID), coarse = new Float32Array(cw * ch)
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) coarse[y * cw + x] = inset.at(x * RING_GRID, y * RING_GRID)
  levels.forEach((level, i) => {
    const gap = level - (levels[i - 1] ?? 0), step = Math.min(10, Math.max(i ? 3 : 1.5, gap)) // dense by the border: a smooth outline seen from aside
    const field = (x: number, y: number) => coarse[Math.min(ch - 1, Math.max(0, y)) * cw + Math.min(cw - 1, Math.max(0, x))] - level // (past the edge: as at it)
    const lines = isolines(cw, ch, insideGrid(cw, ch, (x, y) => field(x, y) > 0), (x0, y0, x1, y1) => {
      const a = field(x0, y0), b = field(x1, y1)
      return a === b ? 0.5 : a / (a - b)
    }, () => true)
    for (const line of lines) {
      const p = resample(smooth(line.map((v) => (v - 0.5) * RING_GRID + 0.5), 4), step)
      for (let k = 0; k < p.length; k += 2) interior(p[k], p[k + 1])
    }
  })
  const top = levels[levels.length - 1]
  for (let y = PLATEAU / 2; y < h; y += PLATEAU) for (let x = PLATEAU / 2; x < w; x += PLATEAU)
    if (inset.sample(x, y) > top + PLATEAU / 2) interior(x, y)
  const frame = xy.length >> 1
  xy.push(-4, -4, w + 4, -4, w + 4, h + 4, -4, h + 4)
  depth.push(0, 0, 0, 0)

  const del = new Delaunator(Float64Array.from(xy))
  const con = new Constrainautor(del, ringEdges)
  const { triangles, halfedges } = del
  // Inside: an odd number of the border's edges away from the frame.
  const nt = triangles.length / 3, side = new Int8Array(nt).fill(-1)
  let start = 0
  while (triangles[start] < frame) start++
  const queue = [Math.floor(start / 3)]
  side[queue[0]] = 0
  while (queue.length) {
    const t = queue.pop()!
    for (let k = 0; k < 3; k++) {
      const e = 3 * t + k, adj = halfedges[e]
      if (adj < 0) continue
      const u = Math.floor(adj / 3)
      if (side[u] >= 0) continue
      side[u] = side[t] ^ (con.isConstrained(e) ? 1 : 0)
      queue.push(u)
    }
  }
  // On the plane, only the border may join two of its points: a chord across the solid between two gets a
  // point of its own off the plane (its triangles fanned from it), a triangle of the border alone its centre.
  const rim = (i: number) => i < borderPoints && !edge[i]
  const lift = (x: number, y: number) => { xy.push(x, y); depth.push(Math.max(0.25, inset.sample(x, y))); return (xy.length >> 1) - 1 }
  const chords = new Map<number, number>()
  const chord = (e: number) => {
    const a = triangles[e], b = triangles[e % 3 === 2 ? e - 2 : e + 1]
    if (!rim(a) || !rim(b) || con.isConstrained(e)) return -1
    const key = Math.min(a, b) * (frame + 4) + Math.max(a, b)
    if (!chords.has(key)) chords.set(key, lift((xy[2 * a] + xy[2 * b]) / 2, (xy[2 * a + 1] + xy[2 * b + 1]) / 2))
    return chords.get(key)!
  }
  const tris: number[] = []
  for (let t = 0; t < nt; t++) {
    if (side[t] !== 1) continue
    const corner = [triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2]]
    const polygon: number[] = []
    for (let k = 0; k < 3; k++) { polygon.push(corner[k]); const m = chord(3 * t + k); if (m >= 0) polygon.push(m) }
    const hub = polygon.findIndex((i) => !rim(i))
    if (hub < 0) { // three points of the border, joined by it
      const [a, b, c] = corner, m = lift((xy[2 * a] + xy[2 * b] + xy[2 * c]) / 3, (xy[2 * a + 1] + xy[2 * b + 1] + xy[2 * c + 1]) / 3)
      tris.push(a, b, m, b, c, m, c, a, m)
      continue
    }
    const n = polygon.length
    for (let k = 1; k < n - 1; k++) tris.push(polygon[hub], polygon[(hub + k) % n], polygon[(hub + k + 1) % n])
  }
  return solid(mask, xy, depth, tris, rim, ringEdges.filter(([a, b]) => edge[a] || edge[b]), edge, o)
}

/** A ring drawn toward its neighbours' middle, `passes` times. */
function smooth(ring: Ring, passes: number): Ring {
  const n = ring.length >> 1
  let r = ring
  for (let pass = 0; pass < passes; pass++) {
    const next = r.slice()
    for (let k = 0; k < n; k++) for (const c of [0, 1])
      next[2 * k + c] = 0.5 * r[2 * k + c] + 0.25 * (r[2 * ((k + n - 1) % n) + c] + r[2 * ((k + 1) % n) + c])
    r = next
  }
  return r
}

/**
 * The front (z < 0) and its mirror behind, sharing the border's points on the
 * plane; where the image's edge cuts the solid, a flat wall (`caps`: border
 * edges with an end on it) between them.
 */
function solid(mask: Mask, xy: number[], inset: number[], tris: number[], rim: (i: number) => boolean,
  caps: [number, number][], edge: number[], o: Build): MeshData {
  const n = xy.length >> 1
  // Parts: points joined by triangles, each keyed by its first border point (stable: the mask's first in raster order).
  const parent = Int32Array.from({ length: n }, (_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  for (let k = 0; k < tris.length; k += 3) for (const j of [1, 2]) {
    const a = find(tris[k]), b = find(tris[k + j])
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b)
  }
  const share = new Map<number, number>()
  const key = (i: number) => {
    const r = find(i)
    if (!share.has(r)) share.set(r, o.depthOf(Math.round(xy[2 * r + 1]) * mask.width + Math.round(xy[2 * r])))
    return share.get(r)!
  }
  const z = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    if (rim(i)) continue
    const u = Math.min(1, inset[i] / o.round), s = Math.sqrt(1 - (1 - u) * (1 - u))
    z[i] = -o.halfDepth * key(i) * s
  }
  // Rounded ridges where a part is thinner than its depth: each point off the border toward its neighbours, twice.
  const near: number[][] = Array.from({ length: n }, () => [])
  for (let k = 0; k < tris.length; k += 3) for (let j = 0; j < 3; j++) near[tris[k + j]].push(tris[k + (j + 1) % 3])
  const fixed = (i: number) => rim(i) || edge[i] > 0
  for (let pass = 0; pass < 2; pass++) {
    const was = z.slice()
    for (let i = 0; i < n; i++) {
      if (fixed(i) || !near[i].length) continue
      let s = 0, m = 0
      for (const j of near[i]) if (!rim(j)) { s += was[j]; m++ } // the border's 0 would dent its ring unevenly
      if (m) z[i] = 0.5 * was[i] + (0.5 * s) / m
    }
  }
  // Vertices: the plane's border, the front's, the back's, the walls'.
  const used = new Int32Array(n).fill(-1)
  let count = 0
  for (const i of tris) if (used[i] < 0) used[i] = rim(i) ? count++ : -2
  const front = new Int32Array(n).fill(-1), back = new Int32Array(n).fill(-1)
  for (let i = 0; i < n; i++) if (used[i] >= 0) front[i] = back[i] = used[i]
  for (let i = 0; i < n; i++) if (used[i] === -2) front[i] = count++
  for (let i = 0; i < n; i++) if (used[i] === -2) back[i] = count++
  const wall: number[] = [] // point, sign (−1 front, 1 back, 0 on the plane) per corner
  for (const [a, b] of caps) {
    const outward = [a, b].reduce((v, i) => [v[0] - (edge[i] & 1) + ((edge[i] >> 1) & 1), v[1] - ((edge[i] >> 2) & 1) + ((edge[i] >> 3) & 1)], [0, 0])
    const corners = [[a, -1], [b, -1], [b, 1], [a, 1]].map(([i, s]) => [i, rim(i) ? 0 : s])
      .filter(([i, s], k, all) => k === 0 || !(i === all[k - 1][0] && s === all[k - 1][1])).filter(([i, s], k, all) => k < all.length - 1 || !(i === all[0][0] && s === all[0][1]))
    for (let k = 1; k + 1 < corners.length; k++) {
      let t = [corners[0], corners[k], corners[k + 1]]
      const p = t.map(([i, s]) => [xy[2 * i], xy[2 * i + 1], -s * z[i]])
      const ux = p[1][0] - p[0][0], uy = p[1][1] - p[0][1], uz = p[1][2] - p[0][2], vx = p[2][0] - p[0][0], vy = p[2][1] - p[0][1], vz = p[2][2] - p[0][2]
      if ((uy * vz - uz * vy) * outward[0] + (uz * vx - ux * vz) * outward[1] < 0) t = [t[0], t[2], t[1]]
      for (const c of t) wall.push(...c)
    }
  }
  const total = count + wall.length / 2
  const positions = new Float32Array(3 * total), uvs = new Float32Array(2 * total), insets = new Float32Array(2 * total)
  const put = (v: number, i: number, zv: number, d: number, share: number) => {
    positions.set([xy[2 * i], xy[2 * i + 1], zv], 3 * v)
    uvs.set([xy[2 * i] / o.texture[0], xy[2 * i + 1] / o.texture[1]], 2 * v)
    insets.set([d, share], 2 * v)
  }
  for (let i = 0; i < n; i++) {
    if (front[i] >= 0) put(front[i], i, z[i], inset[i], key(i))
    if (back[i] >= 0 && back[i] !== front[i]) put(back[i], i, -z[i], inset[i], key(i))
  }
  // Facing the viewer (−z) in front, away behind.
  const indices = new Uint32Array(2 * tris.length + wall.length / 2)
  for (let k = 0; k < tris.length; k += 3) {
    let [a, b, c] = [tris[k], tris[k + 1], tris[k + 2]]
    const cross = (xy[2 * b] - xy[2 * a]) * (xy[2 * c + 1] - xy[2 * a + 1]) - (xy[2 * b + 1] - xy[2 * a + 1]) * (xy[2 * c] - xy[2 * a])
    if (cross > 0) [b, c] = [c, b]
    indices.set([front[a], front[b], front[c]], k)
    indices.set([back[a], back[c], back[b]], tris.length + k)
  }
  for (let k = 0; k < wall.length; k += 2) {
    const v = count + k / 2
    put(v, wall[k], -wall[k + 1] * z[wall[k]], 0, -1) // the border's colour: its band; a flat wall, not the profile
    indices[2 * tris.length + k / 2] = v
  }
  return { positions, normals: vertexNormals(positions, indices), uvs, insets, indices }
}

/** Each vertex's normal: its triangles' (by area), from their winding. */
export function vertexNormals(p: Float32Array, indices: Uint32Array): Float32Array {
  const nrm = new Float64Array(p.length)
  for (let k = 0; k < indices.length; k += 3) {
    const [a, b, c] = [3 * indices[k], 3 * indices[k + 1], 3 * indices[k + 2]]
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const v of [a, b, c]) { nrm[v] += nx; nrm[v + 1] += ny; nrm[v + 2] += nz }
  }
  const out = new Float32Array(p.length)
  for (let v = 0; v < p.length; v += 3) {
    const l = Math.sqrt(nrm[v] * nrm[v] + nrm[v + 1] * nrm[v + 1] + nrm[v + 2] * nrm[v + 2]) || 1
    out[v] = nrm[v] / l; out[v + 1] = nrm[v + 1] / l; out[v + 2] = nrm[v + 2] / l
  }
  return out
}


/** How far inside the border the profile field keeps, pixels (the rounding's reach). */
export const FIELD = 127.5

/**
 * The solid's profile for the material to shade it from, smooth whatever
 * the mesh: per texel (ground pixel i · SCALE, j · SCALE), how far inside the
 * border (0 … FIELD in 16 bits: red high, alpha low) and the way inward (green,
 * blue: −1 … 1), from the inset blurred again (its steps would show).
 */
export function profileField(mask: Mask): { data: Uint8Array; width: number; height: number } {
  const inset = insetField(mask)
  const width = Math.ceil(mask.width / SCALE) + 1, height = Math.ceil(mask.height / SCALE) + 1
  const d = new Float32Array(width * height)
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) d[j * width + i] = inset.sample(i * SCALE, j * SCALE)
  smoothed(d, width, height)
  const at = (i: number, j: number) => d[Math.min(height - 1, Math.max(0, j)) * width + Math.min(width - 1, Math.max(0, i))]
  const data = new Uint8Array(4 * width * height)
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const gx = at(i + 1, j) - at(i - 1, j), gy = at(i, j + 1) - at(i, j - 1)
    const l = Math.sqrt(gx * gx + gy * gy) || 1, k = 4 * (j * width + i)
    const v = Math.round(Math.min(FIELD, Math.max(0, at(i, j))) * 65535 / FIELD) // (16 bits: R high, A low; filtered alike)
    data[k] = v >> 8; data[k + 1] = Math.round((gx / l + 1) * 127.5); data[k + 2] = Math.round((gy / l + 1) * 127.5); data[k + 3] = v & 255
  }
  return { data, width, height }
}
