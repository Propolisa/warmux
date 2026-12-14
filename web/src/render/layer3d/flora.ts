// Vegetation on a generated island's relief (docs/ARCHITECTURE.md "3D
// layers", "Flora"): where palms and grass grow, and their geometry. Pure
// decoration, local to each page: no collisions, nothing sent, nothing of the
// engine's read but the solid's profile field (pillow.ts profileField). The
// placement is a function of that field and the part's seed alone (integer
// hashes, no state), so every page, replay and snapshot of a map grows the
// same plants. These plants lie wholly behind the play plane (z ≥ 0), on the
// solid's back where it faces up (the hills' crests, seen over the plane's
// skyline); those in front of it, on a ledge below the skyline, are
// skirt.ts's.
//
// Frame: the ground image's pixels, x right, y down, z away from the viewer
// (the part's). A plant's own frame: its root at 0, growing toward −y.
import { FIELD } from './pillow'
import { SCALE } from './digs'
import { hash01 } from './generators'
import type { Generator } from './contract'
import type { Profile } from './material'

/** A profile field (pillow.ts profileField): per texel the inset (16 bits, R high A low) and the way in (G, B). */
export type Field = { data: Uint8Array; width: number; height: number }

export type Plant = {
  /** Root, image pixels (z: the solid's back surface there). */
  x: number; y: number; z: number
  /** Turn about the vertical (radians), size, lean (x per unit of height), the plant's depth squashed so it stays behind the plane. */
  yaw: number; scale: number; lean: number; squash: number
  /** Its sway's phase, and which of the kind's variants. */
  phase: number; variant: number
}

/** What grows on a generator's solids, per kind: none for those absent (the amoebas). */
export type Flora = {
  palms: { step: number; spacing: number; chance: number; inset: [number, number]; scale: [number, number] }
  grass: { step: number; chance: number; inset: [number, number]; scale: [number, number]; patch: number }
  /** How much the surface must face up: the way in (2D) at least this far down. */
  up: number
  /** In front of the play plane (skirt.ts): the ledge, its grass and bushes (`step`, `chance`, `scale` as behind). */
  front?: {
    /** Its insets where it leaves the plane, juts out wholly, turns back under and is back on it; how far it juts (pixels); its grid. */
    ledge: { from: number; peak: number; drop: number; to: number; depth: number; grid: number }
    grass: { step: number; chance: number; scale: [number, number]; patch: number }
    bushes: { step: number; chance: number; spacing: number; scale: [number, number] }
    /** The mounds: sites' grid, chance, spacing; how far their centres are under the skyline; half width, reach up and down, how far they jut. */
    mounds: { step: number; chance: number; spacing: number; inset: [number, number]; width: number; up: number; down: number; depth: number }
    /** The pieces on a mound, their scales. */
    big: { bush: [number, number]; grass: [number, number]; rock: [number, number] }
  }
}
export const FLORA: Partial<Record<Generator, Flora>> = {
  island: {
    palms: { step: 6, spacing: 260, chance: 0.05, inset: [5, 18], scale: [1.15, 1.6] },
    grass: { step: 7, chance: 0.9, inset: [2, 22], scale: [0.75, 1.3], patch: 110 },
    up: 0.72,
    front: {
      ledge: { from: 36, peak: 50, drop: 60, to: 150, depth: 14, grid: 8 },
      grass: { step: 9, chance: 0.75, scale: [0.7, 1.05], patch: 130 },
      bushes: { step: 10, chance: 0.08, spacing: 150, scale: [0.85, 1.15] },
      mounds: { step: 40, chance: 0.5, spacing: 420, inset: [240, 420], width: 380, up: 170, down: 600, depth: 200 },
      big: { bush: [2.6, 3.4], grass: [2.2, 2.9], rock: [1.3, 2] },
    },
  },
}

/** Variants of each kind (one mesh each). */
export const VARIANTS = { palm: 1, grass: 3, bush: 2, rock: 2 }

/** A solid's surface, from its profile field and profile: how far in, which way, and its back's depth there. */
export class Surface {
  constructor(readonly field: Field, readonly profile: Profile) {}
  /** Inset (pixels inside the border, 0 outside), bilinear, and the way in (unit, 2D) at the nearest texel. */
  inset(x: number, y: number): number {
    const { width: w, height: h, data } = this.field
    const fx = Math.min(w - 1, Math.max(0, x / SCALE)), fy = Math.min(h - 1, Math.max(0, y / SCALE))
    const i = Math.min(w - 2, Math.floor(fx)), j = Math.min(h - 2, Math.floor(fy)), tx = fx - i, ty = fy - j
    const v = (a: number, b: number) => { const k = 4 * ((j + b) * w + i + a); return ((data[k] << 8) | data[k + 3]) * FIELD / 65535 }
    return (v(0, 0) * (1 - tx) + v(1, 0) * tx) * (1 - ty) + (v(0, 1) * (1 - tx) + v(1, 1) * tx) * ty
  }
  inward(x: number, y: number): [number, number] {
    const { width: w, height: h, data } = this.field
    const k = 4 * (Math.min(h - 1, Math.max(0, Math.round(y / SCALE))) * w + Math.min(w - 1, Math.max(0, Math.round(x / SCALE))))
    return [data[k + 1] / 127.5 - 1, data[k + 2] / 127.5 - 1]
  }
  /** The back's depth (z ≥ 0) at an inset: the quarter-circle profile (pillow.ts). */
  depth(inset: number): number {
    const u = Math.min(1, Math.max(0, inset) / this.profile.round)
    return this.profile.halfDepth * Math.sqrt(1 - (1 - u) * (1 - u))
  }
  /** The inset where the back is at depth z: inside it, at that depth, is rock. */
  insetAt(z: number): number {
    const t = Math.min(1, Math.max(0, z) / this.profile.halfDepth)
    return this.profile.round * (1 - Math.sqrt(1 - t * t))
  }
  /** Whether (x, y) at depth z is inside the solid. */
  solid(x: number, y: number, z: number): boolean {
    return this.inset(x, y) > Math.max(0.5, this.insetAt(z))
  }
}

/** A number in [0, 1) for a texel, a salt and the seed. */
export const rand = (seed: number, i: number, j: number, salt: number) => hash01(((i * 73856093) ^ (j * 19349663) ^ (salt * 83492791)) + seed * 2654435761)
/** Smooth value noise in [0, 1) at (x, y) cells (patches of grass). */
export function noise(seed: number, x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, s = (t: number) => t * t * (3 - 2 * t)
  const at = (a: number, b: number) => rand(seed, i + a, j + b, 7)
  return (at(0, 0) * (1 - s(u)) + at(1, 0) * s(u)) * (1 - s(v)) + (at(0, 1) * (1 - s(u)) + at(1, 1) * s(u)) * s(v)
}

/** Flatter than this, a plant would look a cut-out: none there. */
export const MIN_SQUASH = 0.12

/** A rectangle the palms keep clear of (an image merged into the ground: a 2D tree, a chest), image pixels. */
export type Rect = [number, number, number, number]

/**
 * The plants on a solid: palms (a few, apart) and grass (in patches), where
 * its back faces up, in the band of inset each kind takes; `density` (0 … 1)
 * thins the grass (the Quality). Each plant's depth is squashed so that it
 * reaches no nearer than the plane (its extent: the geometry's `reach`).
 */
export function placeFlora(surface: Surface, flora: Flora, seed: number, density: number, reach: { palm: number; grass: number }, palmHeight: number): Placed {
  const { width, height } = surface.field
  const w = (width - 1) * SCALE, h = (height - 1) * SCALE, margin = 24
  const plant = (x: number, y: number, inset: number, i: number, j: number, salt: number, [s0, s1]: [number, number], r: number, variants: number): Plant => {
    const z = surface.depth(inset), scale = s0 + (s1 - s0) * rand(seed, i, j, salt + 1)
    return { x, y, z, yaw: 2 * Math.PI * rand(seed, i, j, salt + 2), scale, lean: 0, squash: Math.min(1, Math.max(0, z - 1) / (r * scale)),
      phase: 2 * Math.PI * rand(seed, i, j, salt + 3), variant: Math.floor(variants * rand(seed, i, j, salt + 4)) }
  }
  // Where a kind may root: its inset band, facing up, inside the image.
  const site = (step: number, salt: number, [d0, d1]: [number, number]) => {
    const out: { x: number; y: number; inset: number; i: number; j: number }[] = []
    for (let j = 0; j * step < h; j++) for (let i = 0; i * step < w; i++) {
      const x = (i + rand(seed, i, j, salt)) * step, y = (j + rand(seed, i, j, salt + 9)) * step
      if (x < margin || x > w - margin || y < margin || y > h - margin) continue
      const inset = surface.inset(x, y)
      if (inset < d0 || inset > d1 || surface.inward(x, y)[1] < flora.up) continue
      out.push({ x, y, inset, i, j })
    }
    return out
  }
  const palms: Plant[] = []
  const p = flora.palms
  for (const c of site(p.step, 11, p.inset)) {
    if (rand(seed, c.i, c.j, 12) >= p.chance) continue
    const palm = plant(c.x, c.y, c.inset, c.i, c.j, 13, p.scale, reach.palm, VARIANTS.palm)
    if (palm.squash < MIN_SQUASH) continue
    palm.lean = 0.16 * (rand(seed, c.i, c.j, 18) - 0.5)
    if (palms.some((o) => Math.hypot(o.x - palm.x, o.y - palm.y) < p.spacing)) continue
    // Its crown clear of rock at its depth (a hill beside it): the top, and as far out as its fronds, each side.
    const top = palm.y - palmHeight * palm.scale, tx = palm.x + palm.lean * palmHeight * palm.scale, r = 0.8 * reach.palm * palm.scale
    if ([[tx, top], [tx - r, top + 10], [tx + r, top + 10], [palm.x + palm.lean * palmHeight * palm.scale / 2, palm.y - palmHeight * palm.scale / 2]].some(([x, y]) => surface.solid(x, y, palm.z))) continue
    // Its trunk seen from its foot up: no ground of the play plane before it (a nearer ridge would show only its crown).
    let hidden = false
    for (let k = c.inset + 6; k < 0.6 * palmHeight * palm.scale && !hidden; k += 6)
      for (const dx of [-8, 0, 8]) if (surface.inset(palm.x + palm.lean * k + dx, palm.y - k) > 0) hidden = true
    if (hidden) continue
    palms.push(palm)
  }
  const grass: Plant[] = []
  const g = flora.grass
  for (const c of site(g.step, 21, g.inset)) {
    const patch = noise(seed, c.x / g.patch, c.y / g.patch)
    if (rand(seed, c.i, c.j, 22) >= density * g.chance * Math.min(1, Math.max(0, (patch - 0.3) / 0.35))) continue
    const tuft = plant(c.x, c.y, c.inset, c.i, c.j, 23, g.scale, reach.grass, VARIANTS.grass)
    if (tuft.squash < MIN_SQUASH) continue
    tuft.yaw = 0.5 * (tuft.yaw / Math.PI - 1) // (turned a little: its blades face the viewer)
    grass.push(tuft)
  }
  return { palms, grass, bushes: [], rocks: [] }
}

/** A solid's plants, by kind. */
export type Placed = { palms: Plant[]; grass: Plant[]; bushes: Plant[]; rocks: Plant[] }

// ---- Geometry: flat-shaded toon meshes (flora-mesh.ts draws them) --------

/**
 * A plant's mesh: per vertex its position, normal and look: its paint (PAINT),
 * across (−1 … 1 edge to edge: the outline, at the edges), along (rings: an
 * outline where it reaches 1), and its sway (pixels at full wind; the same
 * where two pieces meet, so they stay joined).
 */
export type Geometry = { positions: number[]; normals: number[]; looks: number[]; indices: number[] }
export const PAINT = { trunk: 0, frond: 1, grass: 2, grassDark: 3, rock: 4 }

const geometry = (): Geometry => ({ positions: [], normals: [], looks: [], indices: [] })
const put = (g: Geometry, p: number[], n: number[], look: number[]) => {
  g.positions.push(...p); g.normals.push(...n); g.looks.push(...look)
  return g.positions.length / 3 - 1
}
const norm = (v: number[]) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return v.map((x) => x / l) }
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

/** A palm's size: trunk height, its rings, and where it snaps (a blast): its top's first ring (its top then falls apart, a
 *  body each ring: flora-fall.ts). */
export const PALM = { height: 170, segments: 11, snap: 4, sides: 12, fronds: 9, frond: 100 }
/** Sway at the trunk's top, at a frond's tip (pixels). */
const SWAY = { top: 5, tip: 9, grass: 2.5 }

/** The trunk's axis at t (0 … 1 up): a slight bow; its radius there. */
export const spine = (t: number) => [5 * t * t, -PALM.height * t + 6 * (1 - t), 0]
export const trunkRadius = (t: number) => 11 - 3 * t

/** A palm: its base (the trunk up to the snap) and its top (the rest, the crown), apart (a blast breaks it there). */
export function palm(seed: number): { base: Geometry; top: Geometry } {
  const base = geometry(), top = geometry()
  for (let k = 0; k < PALM.segments; k++) {
    const t0 = k / PALM.segments, t1 = (k + 1) / PALM.segments
    trunkCup(k < PALM.snap ? base : top, spine(t0), spine(t1), trunkRadius(t0), trunkRadius(t1), SWAY.top * t0 * t0, SWAY.top * t1 * t1)
  }
  fronds(top, spine(1), seed, PALM.fronds, PALM.frond, 0.45, 1.5, SWAY.top)
  return { base, top }
}

/** A segment of the trunk on its own (a falling one, flora-fall.ts): a cup of radius 1 (its lip's as tapered as a palm's
 *  are), its foot at 0, its lip a segment's height up (−y). */
export function cup(): Geometry {
  const g = geometry(), h = PALM.height / PALM.segments
  trunkCup(g, [0, 0, 0], [0, -h, 0], 1, trunkRadius(1 / PALM.segments) / trunkRadius(0), 0, 0)
  return g
}

/** The trunk's stacked cups, each wider at its lip (the 2D art's), an outline at each lip: one from `a` (radius `r0`) to `b`
 *  (`r1`), its sway at each. */
function trunkCup(g: Geometry, a: number[], b: number[], r0: number, r1: number, sway0: number, sway1: number) {
  const first = g.positions.length / 3
  for (const [c, radius, v, sway] of [[a, 0.72 * r0, 0, sway0], [b, 1.08 * r1, 1, sway1]] as const) for (let s = 0; s <= PALM.sides; s++) {
    const angle = (2 * Math.PI * s) / PALM.sides, dir = [Math.cos(angle), 0, Math.sin(angle)]
    put(g, [c[0] + radius * dir[0], c[1], c[2] + radius * dir[2]], norm([dir[0], -0.35, dir[2]]), [PAINT.trunk, 0, v, sway])
  }
  for (let s = 0; s < PALM.sides; s++) {
    const p = first + s, q = p + 1, c = p + PALM.sides + 1, d = c + 1
    g.indices.push(p, c, q, q, c, d)
  }
}

/** The ribbons of a frond: FROND segments; its width's profile along it (0 … 1: narrow at both ends, serrated). */
const FROND = 12
const frondWidth = (k: number) => Math.pow(Math.sin(Math.PI * Math.min(1, 0.15 + k / FROND)), 0.8) * (k % 3 === 2 ? 0.5 : 1) // (a few bold notches, as the map's palm)

/** A frond `f` of `count` from a crown's foot (0, 0, 0): its midrib's points (FROND + 1, foot to tip), the way across it,
 *  its width. */
function frond(seed: number, f: number, count: number, size: number, rise0: number, droop0: number) {
  const at = (salt: number) => hash01(seed * 131 + f * 17 + salt)
  const az = (2 * Math.PI * (f + 0.6 * at(1))) / count, rise = rise0 + 0.5 * at(2), droop = droop0 + 0.6 * at(3), length = size * (0.8 + 0.3 * at(4))
  const d = [Math.cos(az), 0, Math.sin(az)], side = [-Math.sin(az), 0, Math.cos(az)], points = [[0, 0, 0]], tangents: number[][] = []
  for (let k = 0; k <= FROND; k++) {
    const angle = rise - droop * (k / FROND) ** 2
    tangents.push([d[0] * Math.cos(angle), -Math.sin(angle), d[2] * Math.cos(angle)])
    if (k < FROND) points.push(points[k].map((v, i) => v + (tangents[k][i] * length) / FROND))
  }
  return { points, tangents, side, width: 0.15 * size }
}

/** A palm's crown's fronds as chains (flora-fall.ts): each its midrib at 0, ⅓, ⅔ and 1 of its length (about the crown's
 *  foot), the way across it, its width. */
export function frondChains(seed: number) {
  return Array.from({ length: PALM.fronds }, (_, f) => {
    const { points, side, width } = frond(seed, f, PALM.fronds, PALM.frond, 0.45, 1.5)
    return { points: [0, 4, 8, 12].map((k) => points[k]), side, width }
  })
}

/** A frond drawn along a chain (flora.glsl's vertex-position): per vertex (where along it 0 … 1, across −1 … 1, its width
 *  there, its share of the full one). */
export function frondChain(): Geometry {
  const g = geometry()
  for (let k = 0; k <= FROND; k++) for (const u of [-1, 0, 1]) put(g, [k / FROND, u, frondWidth(k)], [0, -1, 0], [PAINT.frond, u, 0, 0])
  ribbons(g, 0, FROND)
  return g
}
const ribbons = (g: Geometry, first: number, n: number) => {
  for (let k = 0; k < n; k++) for (const c of [0, 1]) {
    const a = first + 3 * k + c, b = a + 1, e = a + 3, h = e + 1
    g.indices.push(a, e, b, b, e, h)
  }
}

/** Fronds from `at` (a crown's, a bush's): bent ribbons, up at first then hanging, folded along the midrib (two tones in the
 *  light), serrated edges; `rise`, `droop` (radians) their least, `sway` at their foot. */
function fronds(g: Geometry, at0: number[], seed: number, count: number, size: number, rise0: number, droop0: number, sway0: number) {
  for (let f = 0; f < count; f++) {
    const { points, tangents, side, width: w } = frond(seed, f, count, size, rise0, droop0), first = g.positions.length / 3
    points.forEach((p0, k) => {
      const s = k / FROND, p = p0.map((v, i) => v + at0[i])
      const up = norm(cross(side, tangents[k])), width = w * frondWidth(k)
      const fold = up.map((v) => -0.45 * width * v), sway = sway0 + SWAY.tip * s * s
      for (const u of [-1, 0, 1]) {
        const q = u ? p.map((v, i) => v + u * width * side[i] + fold[i]) : p
        const nn = u ? norm(up.map((v, i) => v + 0.6 * u * side[i])) : up
        put(g, q, nn, [PAINT.frond, u, 0, sway])
      }
    })
    ribbons(g, first, FROND)
  }
}

/** A bush: a palm's fronds from the ground (a palmetto), steeper, short. */
export function bush(seed: number): Geometry {
  const g = geometry()
  fronds(g, [0, 2, 0], seed, 8, 36, 0.8, 1.7, 0)
  return g
}

/** A rock: a flattened lumpy ball, flat-faceted, half sunk (its root at its widest's foot). */
export function rock(seed: number): Geometry {
  const g = geometry(), rings = 5, sides = 9
  const at = (i: number, j: number) => {
    const t = (Math.PI * i) / rings, a = (2 * Math.PI * j) / sides, r = 16 * (0.8 + 0.35 * hash01(seed * 37 + (i % rings) * 11 + (j % sides) * 3))
    return [r * 1.4 * Math.sin(t) * Math.cos(a), 4 - r * 0.85 * Math.cos(t) - (i > rings / 2 ? 0 : 0), r * Math.sin(t) * Math.sin(a)]
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < sides; j++) {
    const q = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]
    const n = norm(cross(q[1].map((v, k) => v - q[0][k]), q[2].map((v, k) => v - q[0][k])))
    const first = g.positions.length / 3
    for (const p of q) put(g, p, n.map((v) => -v), [PAINT.rock, 0, 0, 0])
    g.indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
  }
  return g
}

/** How high a geometry reaches above its root (pixels at scale 1). */
export function tallness(...gs: Geometry[]): number {
  let t = 0
  for (const g of gs) for (let k = 1; k < g.positions.length; k += 3) t = Math.max(t, -g.positions[k])
  return t
}

/** A tuft of grass: blades as tapered ribbons, bending outward, facing the viewer; two greens. Few and broad, as the map's
 *  art draws (its fill wider than its outline at zoom 1, never a tuft of ink). */
export function tuft(seed: number): Geometry {
  const g = geometry(), blades = 5
  for (let b = 0; b < blades; b++) {
    const at = (salt: number) => hash01(seed * 977 + b * 29 + salt)
    const x0 = 9 * (at(1) - 0.5), z0 = 4 * at(2), out = Math.sign(x0 || 1) * (0.15 + 0.45 * at(3)), tall = 10 + 8 * at(4)
    const paint = at(5) < 0.45 ? PAINT.grassDark : PAINT.grass
    const n = 4, first = g.positions.length / 3
    for (let k = 0; k <= n; k++) {
      const s = k / n, lean = out * (0.4 + s) // bending as it rises
      const c = [x0 + tall * lean * s * s * 0.8, 3 - (tall + 3) * s, z0]
      const w = 2.8 * (1 - s * s) + 0.1
      const tangent = norm([lean, -1, 0]), across = norm(cross(tangent, [0, 0, 1]))
      for (const u of [-1, 1]) put(g, c.map((v, i) => v + u * w * across[i]), [0, -0.3, -1], [paint, u, 0, SWAY.grass * s * s])
    }
    for (let k = 0; k < n; k++) { const a = first + 2 * k; g.indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3) }
  }
  return g
}

/** How far a geometry reaches from its root's vertical axis (pixels at scale 1): how deep its plant must root. */
export function reach(...gs: Geometry[]): number {
  let r = 0
  for (const g of gs) for (let k = 0; k < g.positions.length; k += 3) r = Math.max(r, Math.hypot(g.positions[k], g.positions[k + 2]))
  return r
}

/** A map's palette for its plants (0 … 1 rgb), from its 2D palm's pixels (RGBA): its greens light and dark, its trunk's browns, its outline. */
export type Palette = { trunk: number[]; frond: number[]; grass: number[]; grassDark: number[]; outline: number[]; rock: number[] }
/** A rock's: a warm grey, as the 2D art's stones. */
const ROCK = [0.55, 0.5, 0.43]
/** As Island's palm-tree.png has it. */
export const PALETTE: Palette = { trunk: [0.37, 0.21, 0.06], frond: [0.28, 0.45, 0.2], grass: [0.3, 0.48, 0.21], grassDark: [0.23, 0.37, 0.16], outline: [0, 0, 0], rock: ROCK }

export function palette(rgba: ArrayLike<number>): Palette | null {
  const greens: number[][] = [], browns: number[][] = []
  for (let k = 0; k < rgba.length; k += 4) {
    const [r, g, b, a] = [rgba[k], rgba[k + 1], rgba[k + 2], rgba[k + 3]]
    if (a < 200 || r + g + b < 60) continue // (the outline)
    if (g > r * 1.1 && g > b * 1.2) greens.push([r, g, b])
    else if (r > g * 1.2 && g > b) browns.push([r, g, b])
  }
  if (greens.length < 50 || browns.length < 20) return null
  // A range of a group by lightness: its mean colour there.
  const tone = (px: number[][], from: number, to: number) => {
    const sorted = px.slice().sort((p, q) => p[0] + p[1] + p[2] - q[0] - q[1] - q[2]), part = sorted.slice(Math.floor(from * sorted.length), Math.ceil(to * sorted.length))
    return [0, 1, 2].map((c) => part.reduce((s, p) => s + p[c], 0) / part.length / 255)
  }
  return { trunk: tone(browns, 0.5, 0.9), frond: tone(greens, 0.5, 0.95), grass: tone(greens, 0.6, 1), grassDark: tone(greens, 0.1, 0.5), outline: [0, 0, 0], rock: ROCK }
}
