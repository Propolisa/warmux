// The craters dug in the play plane's 3D parts, carved out of their meshes
// with Babylon's CSG2 (Manifold), off the main thread (carve-worker.ts). A
// dig's crater is a rough ellipsoid behind the plane, its shape the dig's own
// (seeded by its centre and radius: every peer, replay and rebuild the same):
// its centre behind the plane, deeper or shallower than wide, tilted. In
// front of the plane (z < CLIP) it is clipped to the dig's cylinder, so no
// part of the plane outside the engine's circle is touched; the material's
// cut (digs.ts) is what makes the plane exactly the circle. Behind, it reaches
// at most WALL of the solid's depth there: a bowl, its back wall standing
// however thin the solid, its rim LIP below the old skyline. A part is cut in
// chunks (CHUNK pixels square, each closed): a dig remeshes only the chunks
// its crater reaches.
import { CSG2 } from '@babylonjs/core/Meshes/csg2.js'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js'
import { CreateSphereVertexData } from '@babylonjs/core/Meshes/Builders/sphereBuilder.js'
import { CreateCylinderVertexData } from '@babylonjs/core/Meshes/Builders/cylinderBuilder.js'
import { CreateBoxVertexData } from '@babylonjs/core/Meshes/Builders/boxBuilder.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { hash01 } from './generators'
import { CLIP, CRATER, CRATER_EDGE } from './digs'

/** A chunk's side, pixels. */
export const CHUNK = 512
const FAR = 4096 // (further than any part reaches, pixels)
/** The share of the solid's depth (at each point) a crater may reach: the rest is its back wall. */
const WALL = 0.5
/** How far below the part's top a crater may cut through, pixels: its back wall's rim. */
const LIP = 24

/** A mesh's arrays as sent to and from the worker: positions, normals, uvs (the texture's), uvs2 (inset, share: material.ts). */
export type Geometry = { positions: Float32Array; normals: Float32Array; uvs: Float32Array; uvs2: Float32Array; indices: Uint32Array }
/** A dig, in the parts' pixels: x, y, radius. */
export type Dig = [number, number, number]

/** A chunk: its solid, what of it craters may reach (its depth × WALL), its extent. */
type Chunk = { csg: CSG2; reach: CSG2; box: [number, number, number, number] }

/** A part's chunks, carved as digs come. */
export class Carved {
  readonly chunks: Chunk[] = []
  private readonly uv: [number, number]
  private readonly outer: [number, number, number, number]

  constructor(part: Geometry) {
    // The texture's uvs are the positions scaled (pillow.ts): the craters' walls take them alike.
    let k = 0
    for (let i = 1; i < part.positions.length / 3; i++) if (Math.abs(part.positions[3 * i]) + Math.abs(part.positions[3 * i + 1]) > Math.abs(part.positions[3 * k]) + Math.abs(part.positions[3 * k + 1])) k = i
    this.uv = [part.uvs[2 * k] / (part.positions[3 * k] || 1), part.uvs[2 * k + 1] / (part.positions[3 * k + 1] || 1)]
    const { minimum, maximum } = bounds(part.positions)
    this.outer = [minimum.x, minimum.y, maximum.x, maximum.y]
    // What craters may reach: the part's depth × WALL, and all of it within LIP below its top (the bowl's back rim lower
    // than the old skyline). As crater walls, their normals the part's own (facing out of it, whatever its winding),
    // scaled in z by the inverse.
    const copy = (k: number, dy: number) => {
      const positions = part.positions.map((v, i) => (i % 3 === 2 ? v * k : i % 3 === 1 ? v + dy : v)), normals = part.normals.map((v, i) => (i % 3 === 2 ? v / k : v))
      for (let i = 0; i < normals.length; i += 3) { const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1; normals[i] /= l; normals[i + 1] /= l; normals[i + 2] /= l }
      return solid(withAttributes(Object.assign(new VertexData(), { positions, normals, indices: part.indices }), this.uv))
    }
    const [whole, below, shallow] = [copy(1, 0), copy(1, LIP), copy(WALL, 0)], top = whole.subtract(below), reach = shallow.add(top)
    for (const c of [whole, below, shallow, top]) c.dispose()
    this.split(solid(part), reach, this.outer)
  }

  /** Carves `digs` out of the chunks they reach: those chunks' indices. */
  carve(digs: readonly Dig[]): number[] {
    const craters = digs.map((dig) => crater(dig, this.uv))
    const changed: number[] = []
    this.chunks.forEach((chunk, index) => {
      const reaching = craters.filter((c) => overlap(c.box, chunk.box))
      if (!reaching.length) return
      let volume = chunk.reach.intersect(reaching[0].csg)
      for (const c of reaching.slice(1)) {
        const both = volume.add(chunk.reach.intersect(c.csg))
        volume.dispose()
        volume = both
      }
      const carved = chunk.csg.subtract(volume)
      chunk.csg.dispose(); volume.dispose()
      chunk.csg = carved
      changed.push(index)
    })
    for (const c of craters) c.csg.dispose()
    return changed
  }

  /**
   * A chunk's mesh (its normals rebuilt: the craters' walls face out of them; where they meet the solid's surface, marked
   * CRATER_EDGE), without its faces on the cuts between chunks (inside the solid: its neighbour's alike, carved alike).
   */
  geometry(index: number): Geometry {
    const v = this.chunks[index].csg.toVertexData({ rebuildNormals: true }), ix = v.indices ?? []
    const p = f32(v.positions), at = (k: number) => `${p[3 * k]} ${p[3 * k + 1]} ${p[3 * k + 2]}`
    const box = this.chunks[index].box, cuts = [0, 1, 2, 3].filter((i) => box[i] !== this.outer[i])
    const onCut = (t: number) => cuts.some((i) => [0, 1, 2].every((j) => Math.abs(p[3 * ix[t + j] + (i % 2)] - box[i]) < 1e-3))
    const kept = Array.from({ length: ix.length / 3 }, (_, t) => 3 * t).filter((t) => !onCut(t))
    const g: Geometry = { positions: p, normals: f32(v.normals), uvs: f32(v.uvs), uvs2: f32(v.uvs2), indices: Uint32Array.from(kept.flatMap((t) => [ix[t], ix[t + 1], ix[t + 2]])) }
    const surface = new Set<string>()
    for (let k = 0; k < p.length / 3; k++) if (g.uvs2[2 * k] < CRATER) surface.add(at(k))
    for (let k = 0; k < p.length / 3; k++) if (g.uvs2[2 * k] >= CRATER && surface.has(at(k))) g.uvs2[2 * k] = CRATER_EDGE
    return g
  }

  dispose() { for (const c of this.chunks.splice(0)) { c.csg.dispose(); c.reach.dispose() } }

  // Halves along the longer side (at a chunk's edge) till a chunk's size: each piece closed.
  private split(csg: CSG2, reach: CSG2, box: [number, number, number, number]) {
    const [x0, y0, x1, y1] = box, alongX = x1 - x0 >= y1 - y0, [a, b] = alongX ? [x0, x1] : [y0, y1]
    if (b - a <= CHUNK) return void this.chunks.push({ csg, reach, box })
    const at = a + CHUNK * Math.round((b - a) / CHUNK / 2)
    const half = solid(withAttributes(boxVertexData(alongX ? [x0 - 1, y0 - 1, at, y1 + 1] : [x0 - 1, y0 - 1, x1 + 1, at]), this.uv))
    const [first, second] = [csg, reach].map((s) => [s.intersect(half), s.subtract(half)])
    csg.dispose(); reach.dispose(); half.dispose()
    this.split(first[0], second[0], alongX ? [x0, y0, at, y1] : [x0, y0, x1, at])
    this.split(first[1], second[1], alongX ? [at, y0, x1, y1] : [x0, at, x1, y1])
  }
}

/** A dig's crater: its volume, and its extent (x0, y0, x1, y1). */
export function crater([x, y, r]: Dig, uv: [number, number] = [0, 0]): { csg: CSG2; box: [number, number, number, number] } {
  // Its numbers, from the dig alone.
  const seed = Math.round(x * 2) * 73856093 ^ Math.round(y * 2) * 19349663 ^ Math.round(r * 2) * 83492791
  const u = (k: number) => hash01(seed + k * 0x632be5ab)
  const behind = r * (0.05 + 0.2 * u(1)) // its centre, behind the plane
  const deep = Math.max(r * (0.55 + 0.4 * u(2)), 1.4 * behind) // its half-depth (bounded by the solid: Carved)
  const wide = (1.25 * r) / Math.sqrt(1 - (behind / deep) ** 2) // its half-width: wider than the circle at the plane (rough, tilted)
  const turn = 2 * Math.PI * u(3), tilt = 0.25 * u(4), tiltAxis = 2 * Math.PI * u(5)
  // Rough: its points pushed in or out by a few waves over the sphere.
  const waves = [6, 7, 8].map((k, i) => ({ axis: new Vector3(u(k) - 0.5, u(k + 3) - 0.5, u(k + 6) - 0.5).normalize(), f: 3 + 4 * u(k + 9), phase: 6.283 * u(k + 12), amp: 0.1 / (i + 1) }))
  const sphere = CreateSphereVertexData({ diameter: 2, segments: 6 + Math.min(4, Math.floor(r / 20)) })
  const p = sphere.positions as number[]
  for (let i = 0; i < p.length; i += 3) {
    const d = new Vector3(p[i], p[i + 1], p[i + 2])
    const s = 1 + waves.reduce((sum, w) => sum + w.amp * Math.sin(w.f * Vector3.Dot(d, w.axis) + w.phase), 0)
    p[i] *= s; p[i + 1] *= s; p[i + 2] *= s
  }
  // (each face its own corners: its own normal, the walls faceted as rock)
  const corners = Array.from(sphere.indices!)
  Object.assign(sphere, { positions: corners.flatMap((k) => [p[3 * k], p[3 * k + 1], p[3 * k + 2]]), indices: corners.map((_, i) => i), normals: null, uvs: null })
  sphere.transform(Matrix.Scaling(wide * (1 + 0.25 * u(15)), wide * (1 + 0.25 * u(16)), deep)
    .multiply(Matrix.RotationZ(turn))
    .multiply(Matrix.RotationAxis(new Vector3(Math.cos(tiltAxis), Math.sin(tiltAxis), 0), tilt))
    .multiply(Matrix.Translation(x, y, behind)))
  // In front of CLIP, only what is in the dig's cylinder (its sides inside the circle).
  const reach = 2 * wide
  const cylinder = CreateCylinderVertexData({ height: FAR + CLIP + 2, diameter: 2 * r, tessellation: 48 })
  cylinder.transform(Matrix.RotationX(Math.PI / 2).multiply(Matrix.Translation(x, y, (CLIP - FAR) / 2)))
  const front = solid(withAttributes(boxVertexData([x - reach, y - reach, x + reach, y + reach], [-FAR, CLIP]), uv))
  const hole = solid(withAttributes(cylinder, uv))
  const blocker = front.subtract(hole)
  const shape = solid(withAttributes(sphere, uv))
  const csg = shape.subtract(blocker)
  for (const c of [front, hole, blocker, shape]) c.dispose()
  const { minimum, maximum } = bounds(sphere.positions as number[])
  return { csg, box: [minimum.x, minimum.y, maximum.x, maximum.y] }
}

/** A shape's vertices as a crater's walls: no band, their own normals (share −1: material.ts), the texture's uvs. */
function withAttributes(v: VertexData, [ku, kv]: [number, number]): VertexData {
  const p = v.positions!, n = p.length / 3
  v.uvs = Float32Array.from({ length: 2 * n }, (_, i) => p[3 * (i >> 1) + (i & 1)] * (i & 1 ? kv : ku))
  v.uvs2 = Float32Array.from({ length: 2 * n }, (_, i) => (i & 1 ? -1 : CRATER))
  if (!v.normals) { const normals: number[] = []; VertexData.ComputeNormals(p, v.indices!, normals); v.normals = normals }
  return v
}

/** A closed mesh as CSG2 takes it: wound so its volume is positive (whatever the source's convention). */
function solid(v: VertexData | Geometry): CSG2 {
  const data = Object.assign(new VertexData(), v)
  const p = data.positions!, ix = data.indices!
  let volume = 0
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b, c] = [3 * ix[t], 3 * ix[t + 1], 3 * ix[t + 2]]
    volume += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  // (CSG2 reverses each triangle: a mesh wound the other way is given reversed)
  if (volume > 0) data.indices = Array.from(ix, (_, i) => ix[i - (i % 3) + 2 - (i % 3)])
  return CSG2.FromVertexData(data)
}

function boxVertexData([x0, y0, x1, y1]: number[], [z0, z1] = [-FAR, FAR]): VertexData {
  const v = CreateBoxVertexData({ width: x1 - x0, height: y1 - y0, depth: z1 - z0 })
  v.transform(Matrix.Translation((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))
  return v
}

function bounds(p: ArrayLike<number>) {
  const minimum = new Vector3(Infinity, Infinity, Infinity), maximum = minimum.scale(-1)
  for (let i = 0; i < p.length; i += 3) {
    const v = new Vector3(p[i], p[i + 1], p[i + 2])
    minimum.minimizeInPlace(v); maximum.maximizeInPlace(v)
  }
  return { minimum, maximum }
}

const overlap = (a: number[], b: number[]) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
const f32 = (a: ArrayLike<number> | null | undefined) => Float32Array.from(a ?? [])
