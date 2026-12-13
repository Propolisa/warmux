// The relief in front of the play plane (docs/3D-MAPS.md "In front of the
// plane"), its skirt: where a generated solid's front faces up, a low shelf
// out of it below the skyline (a ledge), and further down here and there a
// broad mound, much nearer, a spur of it running on down into the sea to
// the seabed (no floating platform); both continuous with the plane. Of them
// only the mounds' tops and spurs are drawn (in the plane's look, a shade
// of their own: the script's skin made with `top` and `pattern`, holes cut
// as the plane's): elsewhere the skirt would look as the plane does, its
// pixels shaded twice for nothing.
// On the ledge grow grass and bushes; on a mound a few large pieces (a big
// bush, grass clumps, a rock) that frame the view's bottom and pass by
// faster as it pans. Every plant's top stays below the skyline. Pure,
// seeded, as flora.ts: every page grows the same.
//
// Frame: the ground image's pixels, x right, y down, z away (the skirt at
// z ≤ 0). The skirt is a height field over the plane: its depth on a grid.
import { SCALE } from './digs'
import { FIELD } from './pillow'
import { noise, rand, type Flora, type Placed, type Plant, type Surface } from './flora'

type Front = NonNullable<Flora['front']>
type Ledge = Front['ledge']

/** A plant's depth squashed, and its root so much nearer than the skirt's surface that none of it is behind it (it would show
 *  faint where hidden, drawn again over the objects: the skirt is not); a pixel more. */
const SQUASH = 0.35, ROOT = -1
/** A plant's top this far below the skyline at least (pixels; the plane's: nearer, a plant is drawn a little larger). */
const BELOW = 10
/** How far the ledge's ends taper, about (pixels: a third of it). */
const TAPER = 20
/** How much lower the ledge may be here or there (pixels). */
const SHIFT = 24

export class Skirt {
  /** At each grid node, row by row: how much the ledge juts (0 … 1), its inset there (shifted: `shift`), the skirt's depth (≤ 0). */
  readonly amount: Float32Array
  readonly inset: Float32Array
  readonly z: Float32Array
  readonly columns: number
  readonly rows: number
  readonly ledge: Ledge
  /** The mounds' centres (image pixels). */
  readonly mounds: { x: number; y: number }[] = []
  /** At each grid node, the mounds' spurs' depth (≤ 0, 0: none): drawn wherever they jut. */
  readonly spurs: Float32Array

  constructor(readonly surface: Surface, readonly front: Front, readonly seed: number, density: number) {
    const ledge = (this.ledge = front.ledge)
    const g = ledge.grid, { width, height } = surface.field, c = (this.columns = Math.floor((width - 1) * SCALE / g) + 1)
    this.rows = Math.floor((height - 1) * SCALE / g) + 1
    // How much it juts at a node: where the solid's front faces up (its nearest border above it), in stretches.
    let a = new Float32Array(c * this.rows)
    this.inset = a.map((_, k) => surface.inset((k % c) * g, Math.floor(k / c) * g) - this.shift((k % c) * g))
    for (let k = 0; k < a.length; k++) {
      const x = (k % c) * g, y = Math.floor(k / c) * g
      const d = surface.inset(x, y)
      if (d <= 0 || this.inset[k] > ledge.to) continue
      // (the skyline straight above, as near as the nearest border: under a crest, not where two sides' insets meet)
      let above = 0
      while (above < 1.3 * d + 6 && surface.inset(x, y - above) > 0) above += 2
      if (above >= 1.3 * d + 6) continue
      a[k] = smooth(0.8, 0.95, surface.inward(x, y)[1]) * smooth(0.3, 0.55, noise(seed + 5, x / 400, 0))
    }
    // (smoothed: its ends long slopes)
    for (let pass = 0; pass < 3; pass++) a = blur(a, c, this.rows, Math.round(TAPER / g))
    this.amount = a.map((v, k) => {
      const i = k % c, j = Math.floor(k / c)
      return v * Math.min(1, Math.min(i, j, c - 1 - i, this.rows - 1 - j) / 4)
    })
    this.z = this.amount.map((v, k) => -ledge.depth * v * profile(ledge, this.inset[k]))
    // The mounds: deep under the skyline, apart; each a dome (steeper above, where it faces up), less toward the solid's border.
    const m = front.mounds, w = (width - 1) * SCALE, h = (height - 1) * SCALE
    for (let j = 0; j * m.step < h; j++) for (let i = 0; i * m.step < w; i++) {
      const x = (i + rand(seed, i, j, 51)) * m.step, y = (j + rand(seed, i, j, 52)) * m.step
      if (x < m.width / 2 || x > w - m.width / 2 || rand(seed, i, j, 53) >= density * m.chance) continue
      let d = 0 // (how far under the skyline straight above: the field's insets reach not so far)
      while (d <= m.inset[1] && surface.inset(x, y - d) > 0) d += 4
      if (d < m.inset[0] || d > m.inset[1] || this.mounds.some((o) => Math.hypot(o.x - x, o.y - y) < m.spacing)) continue
      this.mounds.push({ x, y })
    }
    for (const o of this.mounds) {
      for (let j = Math.max(0, Math.floor((o.y - m.up) / g)); j < this.rows && j * g < o.y + m.down; j++)
        for (let i = Math.max(0, Math.floor((o.x - m.width) / g)); i < c && i * g < o.x + m.width; i++) {
          const dx = (i * g - o.x) / m.width, dy = (j * g - o.y) / (j * g < o.y ? m.up : m.down), q = dx * dx + dy * dy, k = j * c + i
          if (q < 1) this.z[k] = Math.min(this.z[k], -m.depth * (1 - q) * (1 - q) * smooth(0, 120, surface.inset(i * g, j * g)))
        }
    }
    // Out of each a spur, from inside its top (rounded there, flaring into it) on down to the seabed (the image's bottom, under the sea), as
    // deep as its middle, winding a little: a dune running down into the sea, not floating; the plane's sand between them.
    this.spurs = new Float32Array(this.z.length)
    for (const [n, o] of this.mounds.entries()) {
      const cap = SPUR.cap * m.up
      for (let j = Math.max(0, Math.floor((o.y - cap) / g)); j < this.rows; j++) {
        const y = j * g, dy = y - o.y, ry = Math.min(0, dy) / cap, half = SPUR.width * m.width * (1 + SPUR.flare * (1 - smooth(0, m.up, dy)))
        const mid = o.x + SPUR.wind * m.width * (noise(seed + 11 + n, dy / SPUR.bend, 0) - 0.5) * smooth(0, m.down, dy)
        for (let i = Math.max(0, Math.floor((mid - half) / g)); i < c && i * g < mid + half; i++) {
          const dx = (i * g - mid) / half, q = dx * dx + ry * ry, k = j * c + i
          if (q >= 1) continue
          this.spurs[k] = Math.min(this.spurs[k], -m.depth * (1 - q) * (1 - q) * smooth(0, 120, surface.inset(i * g, y)))
          this.z[k] = Math.min(this.z[k], this.spurs[k])
        }
      }
    }
    // Nowhere nearer than REACH times its distance from the solid's border: nearer, drawn larger and panning faster (at most
    // 2/3 of its depth past where it is, whatever the view), it would show past the silhouette; so it closes onto it.
    const edge = distances(surface, c, this.rows, g)
    for (const a of [this.z, this.spurs]) a.forEach((z, k) => { const l = REACH * edge[k]; if (z < 0 && l < Infinity) a[k] = z * l / ((z ** 8 + l ** 8) ** (1 / 8)) })
  }

  /** How much lower than `ledge` says the ledge is at x (pixels of inset, 0 … SHIFT): not quite along the skyline. */
  shift(x: number): number { return SHIFT * noise(this.seed + 9, x / 300, 0) }

  /** The skirt's depth (≤ 0, 0: none) at (x, y), bilinear. */
  depth(x: number, y: number): number {
    const g = this.ledge.grid, fx = Math.min(this.columns - 1.001, Math.max(0, x / g)), fy = Math.min(this.rows - 1.001, Math.max(0, y / g))
    const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j, at = (a: number, b: number) => this.z[(j + b) * this.columns + i + a]
    return (at(0, 0) * (1 - tx) + at(1, 0) * tx) * (1 - ty) + (at(0, 1) * (1 - tx) + at(1, 1) * tx) * ty
  }

  /**
   * The skirt's mesh, its mounds' tops (where one faces up and juts out) and spurs:
   * the grid's cells, clipped there (no steps of the grid's); normals and
   * insets the plane's (shaded as it is, its band where the plane's is: its
   * relief seen in its own shade, what grows on it and as the view pans).
   */
  geometry(): { positions: number[]; normals: number[]; uvs2: number[]; indices: number[] } {
    const { columns: c, rows: r, z } = this, g = this.ledge.grid
    const positions: number[] = [], normals: number[] = [], uvs2: number[] = [], indices: number[] = [], index = new Int32Array(c * r).fill(-1)
    // A vertex: x y z, normal, how far inside the top, its node (−1: made by a clip).
    type V = number[]
    const node = (i: number, j: number): V => {
      const k = j * c + i, up = (z[Math.max(0, j - 1) * c + i] - z[Math.min(r - 1, j + 1) * c + i]) / (2 * g) // (how much it faces up)
      return [i * g, j * g, z[k], 0, 0, -1, Math.max((up - TOP) / 0.1 - Math.max(0, z[k] + TOP_Z) / RAMP, -(this.spurs[k] + TOP_Z) / RAMP), k]
    }
    const emit = (v: V) => {
      if (v[7] >= 0 && index[v[7]] >= 0) return index[v[7]]
      const n = positions.length / 3
      positions.push(v[0], v[1], v[2]); normals.push(v[3], v[4], v[5]); uvs2.push(this.surface.inset(v[0], v[1]), 0)
      if (v[7] >= 0) index[v[7]] = n
      return n
    }
    for (let j = 0; j + 1 < r; j++) for (let i = 0; i + 1 < c; i++) {
      const quad = [node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)]
      if (quad.every((v) => v[6] < 0)) continue
      const poly = clip(quad)
      const ids = poly.map(emit)
      for (let t = 1; t + 1 < ids.length; t++) indices.push(ids[0], ids[t], ids[t + 1])
    }
    return { positions, normals, uvs2, indices }
  }
}

/** Its top: where it faces up at least this much (its depth's change by y, down), and juts this far (a mound's: the ledge,
 *  thin, has none, no line along the skyline; drawn, with the spurs where they jut that far, the rest is not). */
const TOP = 0.25, TOP_Z = 30
/** A mound's spur: its half width (a share of the mound's) and how much wider it flares at its top, its rounded top's reach above the centre (a share of the mound's), how far it winds (a share of the mound's half width) and over how long. */
const SPUR = { width: 0.3, cap: 0.5, flare: 1.5, wind: 0.5, bend: 400 }
/** Over how much depth (pixels) its top starts at TOP_Z: a smooth edge, not the grid's steps. */
const RAMP = 2

/** A polygon's part in the top (its vertices' field 6 ≥ 0), its new corners on the edge. */
function clip(poly: number[][]): number[][] {
  const out: number[][] = []
  poly.forEach((a, n) => {
    const b = poly[(n + 1) % poly.length]
    if (a[6] >= 0) out.push(a)
    if ((a[6] >= 0) !== (b[6] >= 0)) {
      const t = a[6] / (a[6] - b[6]), v = a.map((x, m) => x + (b[m] - x) * t)
      v[7] = -1
      out.push(v)
    }
  })
  return out
}

/** How near it may come at most, a share of its distance from the solid's border (under 3/2: see above). */
const REACH = 1.2

/** At each grid node, its distance from the solid's border (pixels): the surface's inset, beyond its reach (FIELD) chamfered on. */
function distances(surface: Surface, c: number, r: number, g: number): Float32Array {
  const d = new Float32Array(c * r).map((_, k) => { const v = surface.inset((k % c) * g, Math.floor(k / c) * g); return v < FIELD - g ? v : Infinity })
  const pass = (k: number, i: number, j: number, steps: [number, number][]) => {
    for (const [a, b] of steps) if (i + a >= 0 && i + a < c && j + b >= 0 && j + b < r) d[k] = Math.min(d[k], d[(j + b) * c + i + a] + g * Math.hypot(a, b))
  }
  for (let k = 0; k < d.length; k++) pass(k, k % c, Math.floor(k / c), [[-1, 0], [-1, -1], [0, -1], [1, -1]])
  for (let k = d.length - 1; k >= 0; k--) pass(k, k % c, Math.floor(k / c), [[1, 0], [1, 1], [0, 1], [-1, 1]])
  return d
}

/** The ledge's section by inset: a quarter circle out from the plane (its top, a shelf), its face, then a long slope back onto it. */
function profile(l: Ledge, inset: number) {
  if (inset <= l.from || inset >= l.to) return 0
  if (inset < l.peak) { const u = 1 - (inset - l.from) / (l.peak - l.from); return Math.sqrt(1 - u * u) }
  return 1 - smooth(l.drop, l.to, inset)
}

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/** A box blur of a grid, `r` nodes each way. */
function blur(a: Float32Array, c: number, r: number, k: number) {
  const out = new Float32Array(a.length), tmp = new Float32Array(a.length)
  for (let j = 0; j < r; j++) for (let i = 0; i < c; i++) {
    let s = 0, n = 0
    for (let d = -k; d <= k; d++) if (i + d >= 0 && i + d < c) { s += a[j * c + i + d]; n++ }
    tmp[j * c + i] = s / n
  }
  for (let j = 0; j < r; j++) for (let i = 0; i < c; i++) {
    let s = 0, n = 0
    for (let d = -k; d <= k; d++) if (j + d >= 0 && j + d < r) { s += tmp[(j + d) * c + i]; n++ }
    out[j * c + i] = s / n
  }
  return out
}

/** Whether a plant `top` tall and `r` wide (each side) at (x, y) stays in front of the solid's face: below its skyline. */
function below(surface: Surface, x: number, y: number, top: number, r: number) {
  for (let k = 0; k <= top; k += 4) for (const dx of [-r, 0, r]) if (surface.inset(x + dx, y - k) <= 0) return false
  return true
}

/**
 * The plants on a skirt: on its ledge's shelf grass (in patches) and bushes
 * (a few, apart); on each mound's upper side a big bush, grass clumps and a
 * rock (some of them). Rooted in it, their tops below the skyline (all of
 * their height, as wide as they are, in front of the solid's face); `size`:
 * each kind's height and reach (at scale 1); `density` thins them.
 */
export function placeFront(skirt: Skirt, flora: Front, seed: number, density: number,
  size: Record<'grass' | 'bush' | 'rock', [number, number]>, variants: { grass: number; bush: number }): Placed {
  const { surface, ledge } = skirt, { width, height } = surface.field, w = (width - 1) * SCALE, h = (height - 1) * SCALE
  const shelf = [2, 0.45 * (ledge.peak - ledge.from)].map((d) => ledge.from + d)
  const plant = (x: number, y: number, scale: number, wide: number, salt: number, variants: number): Plant => {
    const at = (k: number) => rand(seed, Math.round(x), Math.round(y), salt + k)
    return { x, y, z: skirt.depth(x, y) + ROOT - SQUASH * wide * scale, yaw: 2 * Math.PI * at(2), scale, lean: 0, squash: SQUASH, phase: 2 * Math.PI * at(3), variant: Math.floor(variants * at(4)) }
  }
  // Where a plant may root on the ledge: on its shelf, which juts there; its height and width (scaled) in front of the face.
  const sites = (step: number, salt: number, [s0, s1]: [number, number], [tall, wide]: [number, number], variant: number): Plant[] => {
    const out: Plant[] = []
    for (let j = 0; j * step < h; j++) for (let i = 0; i * step < w; i++) {
      const x = (i + rand(seed, i, j, salt)) * step, y = (j + rand(seed, i, j, salt + 9)) * step, inset = surface.inset(x, y)
      if (inset < shelf[0] + skirt.shift(x) || inset > shelf[1] + skirt.shift(x)) continue
      if (skirt.depth(x, y) > -0.6 * ledge.depth) continue // (a thin ledge there: nothing to root in)
      const scale = s0 + (s1 - s0) * rand(seed, i, j, salt + 1)
      if (below(surface, x, y, tall * scale + BELOW, 0.7 * wide * scale)) out.push(plant(x, y, scale, wide, salt, variant))
    }
    return out
  }
  const g = flora.grass
  const grass = sites(g.step, 31, g.scale, size.grass, variants.grass).filter((p, k) => {
    const patch = noise(seed, p.x / g.patch, p.y / g.patch)
    return rand(seed, k, 0, 32) < density * g.chance * Math.min(1, Math.max(0, (patch - 0.25) / 0.35))
  })
  const b = flora.bushes, bushes: Plant[] = [], rocks: Plant[] = []
  for (const bush of sites(b.step, 41, b.scale, size.bush, variants.bush)) {
    if (rand(seed, Math.round(bush.x), Math.round(bush.y), 42) >= density * b.chance) continue
    if (bushes.some((o) => Math.hypot(o.x - bush.x, o.y - bush.y) < b.spacing)) continue
    bushes.push(bush)
  }
  // On the mounds: each piece across its upper side (`along`: −1 … 1 of its half width), as large as fits below the skyline.
  const m = flora.mounds, big = flora.big
  skirt.mounds.forEach((o, n) => {
    const at = (k: number) => rand(seed, n, 0, 60 + k), side = at(0) < 0.5 ? -1 : 1
    const pieces: [Plant[], [number, number], [number, number], number, number][] = [
      [bushes, big.bush, size.bush, variants.bush, side * 0.25 * at(1)],
      ...[0.45, -0.6, 0.8].map((u, k): [Plant[], [number, number], [number, number], number, number] => [grass, big.grass, size.grass, variants.grass, side * u * (0.8 + 0.4 * at(2 + k))]),
      ...(at(9) < 0.7 ? [[rocks, big.rock, size.rock, 1, -side * (0.3 + 0.2 * at(8))] as [Plant[], [number, number], [number, number], number, number]] : []),
    ]
    pieces.forEach(([list, [s0, s1], [tall, wide], variant, along], k) => {
      const x = o.x + along * 0.6 * m.width, y = o.y - 0.45 * m.up * Math.sqrt(1 - along * along * 0.36)
      for (let scale = s0 + (s1 - s0) * at(20 + k); scale >= s0 * 0.6; scale *= 0.8)
        if (below(surface, x, y, tall * scale + BELOW, 0.7 * wide * scale)) { list.push(plant(x, y, scale, wide, 70 + 10 * k, variant)); break }
    })
  })
  for (const t of grass) t.yaw = 0.5 * (t.yaw / Math.PI - 1) // (turned a little: its blades face the viewer)
  return { palms: [], grass, bushes, rocks }
}
