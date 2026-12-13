// Palms' tops falling apart (flora-mesh.ts's breaks) in the script's physics
// (physics.ts: AVBD's on the GPU, or our verlet). A top is its trunk's
// segments, each a body, jointed until a blast or a hard landing breaks them
// apart, and its crown's fronds, soft: they bend, droop and flop as they
// land. The pieces tumble and come to rest on the solid (dug holes out),
// never before the play plane. Hard knocks of the crown shed leaves (a few
// flakes: gravity, drag, a sideways sway). A wreck at rest lies a while,
// then shrinks away; a blast near it throws it again. Drawn as thin
// instances: one cup mesh for every segment, the fronds along their chains
// (flora.glsl), the leaves. All local to the page.
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { hash01 } from './generators'
import { cup, frondChain, frondChains, PAINT, PALM, spine, trunkRadius, type Geometry, type Plant } from './flora'
import { STEP, STEPS, type Falling, type Ground, type Physics, type Wreck } from './physics'

/** A kind's mesh drawn as thin instances (flora-mesh.ts makes them): its buffers, written in place; a chained one's
 *  chains (CHAIN's: its points 0 … 3, the first's w its width; the way across it). */
export type Instanced = { mesh: Mesh; matrices: Float32Array; inst: Float32Array; chain: Float32Array[] }
export const CHAIN = ['floraC0', 'floraC1', 'floraC2', 'floraC3', 'floraSide']

export type Wrecks = {
  /** The script's physics (till then, none fall). */
  use(physics: Physics): void
  /** A palm's top falls apart: `shape` the palm's matrix, `com` its top's centre of mass (image pixels), thrown at `v`
   *  (pixels/s) turning at `spin` (radians/s, as the view turns); false if it cannot (no physics, WRECKS falling). */
  fall(p: Plant, shape: Matrix, com: Vector3, v: Vector3, spin: number): boolean
  /** The water's top (image pixels): what sinks under it goes. */
  water(y: number): void
  /** A hole dug (image pixels; replayed ones too): the ground there looked at again. */
  dig(x: number, radius: number): void
  /** A blast: the wrecks near it thrown. */
  blast(x: number, y: number, radius: number): void
  /** Each frame, at game time `t` (seconds). */
  update(t: number): void
  dispose(): void
}

/** Wrecks at once; leaves at once; a wreck's times (s): falling at most, lying, shrinking away. */
const WRECKS = 4, LEAVES = 40, FALL = 8, LIE = 6, VANISH = 0.8
/** The trunk's segments that fall (from the snap up); fronds a crown. */
const SEGMENTS = PALM.segments - PALM.snap, FRONDS = PALM.fronds
/** A knock of the crown (its velocity's change, pixels/s) that sheds leaves (one each SHED more), at most so many a knock,
 *  so many a wreck, so often (s). */
const KNOCK = 220, SHED = 120, SHEDS = 3, SHED_MOST = 9, SHED_EVERY = 0.25
/** A blast's push on a wreck at its centre (pixels/s). */
const BLAST = 450
/** At rest: slower than this (pixels/s) so long (s). The ground sampled so finely (pixels); a blast reaches wrecks so far. */
const STILL = 18, STILL_FOR = 0.5, GRID = 8, REACH = 400
/** How far behind the solid's back (pixels) what falls may go: a crown's fronds reach that far, and lie there on its top. */
const BACK = 80
/** A leaf's fall: its drag (1/s), its sway (pixels/s, sideways only), its life (s), gravity (pixels/s²). */
const DRAG = 4, FLUTTER = 50, LIFE = 2, GRAVITY = 700

type Fall = { slot: number; falling: Falling; local: Matrix[]; start: number; still: number; rest: number
  scale: number; shed: number; shedAt: number }
type Leaf = { at: Vector3; v: Vector3; turn: Vector3; spin: Vector3; from: number; size: number; lying: boolean }

/** `make` the kinds (a segment's cup, the fronds' chains, the leaves); `solid` the ground (dug holes out), as deep as
 *  `depth`, as high as `height` (image pixels). */
export function createWrecks(make: (name: string, g: Geometry, n: number, chained?: boolean) => Instanced,
  solid: (x: number, y: number, z: number) => boolean, width: number, depth: number, height: number, seed: number): Wrecks {
  const cups = make('palm segment', cup(), WRECKS * SEGMENTS), leafKind = make('leaf', leaf(), LEAVES)
  const rest = frondChains(seed), fronds = make('fronds', frondChain(), WRECKS * FRONDS, true)
  for (let i = 0; i < WRECKS * FRONDS; i++) { hide(fronds, i); fronds.inst.set([0, 1, 0, 0], 4 * i) } // (unsquashed: the chain is as it is)
  fronds.mesh.thinInstanceBufferUpdated('floraInst')
  for (const a of CHAIN) fronds.mesh.thinInstanceBufferUpdated(a)
  let physics: Physics | null = null, wrecks: Fall[] = [], leaves: (Leaf | null)[] = Array(LEAVES).fill(null)
  let clock = 0, simulated = 0, salt = 0, sea = Infinity
  const random = () => hash01(seed * 7919 + ++salt)
  const m = new Matrix(), chain = [0, 1, 2, 3].map(() => new Vector3()), side = new Vector3()

  // The ground: the solid's top sampled every GRID pixels (x) and depths (z), each column looked down from the image's top
  // (coarsely first), deeper from the last (deeper is lower); after a dig, from where it was (a dig only takes). Between
  // samples, bilinear; the image's bottom where none.
  const columns = Math.ceil(width / GRID) + 1, depths = [...Array(Math.ceil(depth / GRID)).keys()].map((j) => j * GRID).concat(depth)
  const tops = new Float32Array(columns * depths.length)
  const scan = (i: number, fresh: boolean) => {
    const x = Math.min(width, i * GRID)
    let y = fresh ? 0 : tops[i * depths.length]
    if (fresh) while (y < height && !solid(x, y + 8, 0)) y += 8
    depths.forEach((z, j) => {
      y = Math.max(y, tops[i * depths.length + j])
      while (y < height && !solid(x, y, z)) y += fresh ? 1 : 2
      tops[i * depths.length + j] = y
    })
  }
  for (let i = 0; i < columns; i++) scan(i, true)
  const ground: Ground = {
    width, height, depth: depth + BACK,
    top(x, z) {
      const at = (i: number, j: number) => tops[Math.min(columns - 1, Math.max(0, i)) * depths.length + Math.min(depths.length - 1, Math.max(0, j))]
      const i = Math.floor(x / GRID), j = Math.floor(z / GRID), u = x / GRID - i, v = Math.min(1, Math.max(0, z / GRID - j))
      return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
    },
  }

  const drop = (w: Fall) => {
    w.falling.dispose()
    cups.matrices.fill(0, 16 * SEGMENTS * w.slot, 16 * SEGMENTS * (w.slot + 1))
    for (let f = 0; f < FRONDS; f++) hide(fronds, w.slot * FRONDS + f)
  }
  /** A wreck into its buffers, shrunk by `shrink` toward each piece's centre. */
  const draw = (w: Fall, shrink: number) => {
    w.local.forEach((local, k) => {
      w.falling.pose(k, m)
      local.multiplyToRef(m, m)
      if (shrink < 1) { const c = m.getTranslation(); m.multiplyToRef(Matrix.Translation(-c.x, -c.y, -c.z).multiply(Matrix.Scaling(shrink, shrink, shrink)).multiply(Matrix.Translation(c.x, c.y, c.z)), m) }
      m.copyToArray(cups.matrices, 16 * (w.slot * SEGMENTS + k))
    })
    for (let f = 0; f < FRONDS; f++) {
      w.falling.frond(f, chain, side)
      if (shrink < 1) for (const q of chain) Vector3.LerpToRef(chain[0], q, shrink, q)
      const i = w.slot * FRONDS + f
      chain.forEach((q, k) => fronds.chain[k].set([q.x, q.y, q.z, k ? 0 : rest[f].width * w.scale * shrink], 4 * i))
      fronds.chain[4].set([side.x, side.y, side.z, 0], 4 * i)
    }
  }
  /** A crown's place now (image pixels). */
  const crown = (w: Fall) => { w.falling.pose(SEGMENTS - 1, m); return m.getTranslation() }

  /** A knocked crown's leaves, shed where it is, falling. */
  const shed = (w: Fall, count: number) => {
    if (count <= 0) return
    w.shed += count; w.shedAt = clock
    const at = crown(w)
    for (let n = 0; n < count; n++) {
      const free = leaves.indexOf(null), slot = free >= 0 ? free : leaves.reduce((a, l, i) => (l!.from < leaves[a]!.from ? i : a), 0)
      leaves[slot] = {
        at: at.add(new Vector3((random() - 0.5) * 80 * w.scale, (random() - 0.5) * 30 * w.scale, random() * 20)),
        v: new Vector3((random() - 0.5) * 160, -20 - 80 * random(), 0),
        turn: new Vector3(random() * 6, random() * 6, random() * 6), spin: new Vector3(random() * 8 - 4, random() * 8 - 4, random() * 8 - 4),
        from: clock, size: w.scale * (0.8 + 0.5 * random()), lying: false,
      }
    }
  }

  return {
    use(p) { physics = p },
    dig(x, radius) {
      for (let i = Math.max(0, Math.floor((x - radius) / GRID)); i <= Math.min(columns - 1, Math.ceil((x + radius) / GRID)); i++) scan(i, false)
    },
    water(y) { sea = y },
    fall(p, shape, com, v, spin) {
      const slot = [...Array(WRECKS).keys()].find((s) => !wrecks.some((w) => w.slot === s))
      if (!physics || slot === undefined) return false
      const { wreck, cups: local } = breakOff(p, shape, rest, com, v, spin, random)
      const falling = physics.solver.fall(wreck, ground)
      cups.inst.fill(0, 4 * SEGMENTS * slot, 4 * SEGMENTS * (slot + 1))
      for (let k = 0; k < SEGMENTS; k++) cups.inst.set([p.phase, 1, 0, 0], 4 * (SEGMENTS * slot + k)) // (round: its bodies keep it behind the plane)
      cups.mesh.thinInstanceBufferUpdated('floraInst')
      wrecks.push({ slot, falling, local,
        start: clock, still: 0, rest: 0, scale: p.scale, shed: 0, shedAt: -1 })
      return true
    },
    blast(x, y, radius) {
      const reach = Math.min(REACH, 4 * radius + 140)
      for (const w of wrecks) {
        const c = crown(w)
        if (Math.hypot(c.x - x, c.y - y) > reach + 200) continue
        w.falling.push(x, y, reach, BLAST)
        Object.assign(w, { rest: 0, still: 0, start: clock })
      }
    },
    update(t) {
      const dt = Math.max(0, t - clock)
      clock = t
      // Fixed steps from the last one taken (behind: at most STEPS a frame, the rest dropped; none while all rest).
      const moving = wrecks.some((w) => !w.rest)
      if (!moving || t < simulated || t - simulated > 0.5) simulated = moving ? t - STEP : t
      const steps = Math.min(STEPS, Math.floor((t - simulated) / STEP))
      simulated = steps === STEPS ? Math.max(simulated + steps * STEP, t - STEP) : simulated + steps * STEP
      wrecks = wrecks.filter((w) => {
        if (!w.rest) {
          w.falling.advance(steps)
          const knock = w.falling.knock()
          if (knock > KNOCK && clock - w.shedAt > SHED_EVERY) shed(w, Math.min(SHEDS, SHED_MOST - w.shed, Math.floor((knock - KNOCK) / SHED) + 1))
          w.still = w.falling.speed() < STILL ? w.still + dt : 0
          if (w.still > STILL_FOR || t - w.start > FALL) w.rest = t
        }
        if ((!w.rest || w.rest > t - LIE) && crown(w).y > sea) w.rest = t - LIE // (sunk: going at once)
        const shrink = w.rest ? 1 - Math.min(1, Math.max(0, t - w.rest - LIE) / VANISH) : 1
        draw(w, shrink)
        if (shrink > 0) return true
        drop(w)
        return false
      })
      if (wrecks.length || steps) {
        cups.mesh.thinInstanceBufferUpdated('matrix')
        for (const a of CHAIN) fronds.mesh.thinInstanceBufferUpdated(a)
      }
      // The leaves: flakes, falling slowly, fluttering, turning; lying where they land; gone after LIFE.
      leaves.forEach((l, i) => {
        if (l && !l.lying) {
          l.v.y += GRAVITY * dt
          l.v.scaleInPlace(Math.exp(-DRAG * dt))
          l.at.addInPlace(l.v.scale(dt)).addInPlaceFromFloats(FLUTTER * Math.sin(6 * (t - l.from) + 5 * l.size) * dt, 0, 0)
          l.turn.addInPlace(l.spin.scale(dt))
          if (solid(l.at.x, l.at.y, l.at.z)) { l.lying = true; l.turn.x = l.turn.z = 0 }
        }
        const s = l ? l.size * Math.min(1, Math.max(0, (LIFE - (t - l.from)) / 0.5)) : 0
        if (l && s <= 0) leaves[i] = null
        ;(l && s > 0 ? Matrix.Scaling(s, s, s).multiply(Matrix.RotationYawPitchRoll(l.turn.y, l.turn.x, l.turn.z)).multiply(Matrix.Translation(l.at.x, l.at.y, l.at.z)) : Matrix.Scaling(0, 0, 0))
          .copyToArray(leafKind.matrices, 16 * i)
      })
      leafKind.mesh.thinInstanceBufferUpdated('matrix')
    },
    dispose() {
      for (const w of wrecks) drop(w)
      wrecks = []
    },
  }
}

/** A palm's top as it breaks off (`shape` the palm's matrix, `rest` its fronds' chains; thrown as `fall` says): its trunk's
 *  segments, each a cup from ring k to k + 1 (its centre, its axis), and its fronds, image pixels; and for each segment
 *  the matrix that draws the cup mesh there from its centre. */
export function breakOff(p: Plant, shape: Matrix, rest: ReturnType<typeof frondChains>, com: Vector3, v: Vector3, spin: number,
  random: () => number): { wreck: Wreck; cups: Matrix[] } {
  const at = (q: number[], g = shape) => Vector3.TransformCoordinates(new Vector3(...q), g)
  const segments = [...Array(SEGMENTS).keys()].map((n) => {
    const k = PALM.snap + n, t0 = k / PALM.segments, t1 = (k + 1) / PALM.segments, a = spine(t0), b = spine(t1)
    const foot = at(a), head = at(b), along = head.subtract(foot), centre = foot.add(head).scaleInPlace(0.5)
    const tilt = Math.atan2(b[0] - a[0], a[1] - b[1]), r = trunkRadius(t0)
    const cup = Matrix.Scaling(r, (a[1] - b[1]) / (PALM.height / PALM.segments), r).multiply(Matrix.RotationZ(-tilt))
      .multiply(Matrix.Translation(a[0], a[1], a[2])).multiply(shape).multiply(Matrix.Translation(-centre.x, -centre.y, -centre.z))
    return { at: centre, axis: along.normalize(), length: Vector3.Distance(foot, head), radius: trunkRadius((t0 + t1) / 2) * p.scale, cup }
  })
  const crown = Matrix.Translation(...(spine(1) as [number, number, number])).multiply(shape)
  return {
    wreck: {
      segments, v, spin, com, scale: p.scale,
      fronds: rest.map((f) => ({ points: f.points.map((q) => at(q, crown)), side: Vector3.TransformNormal(new Vector3(...f.side), crown).normalize(),
        width: f.width * p.scale, strength: random() })),
      strength: segments.slice(1).map(() => random()),
    },
    cups: segments.map((s) => s.cup),
  }
}

/** A chain's instance not drawn: no width (its points apart, so that its shape is still defined). */
function hide(k: Instanced, i: number) {
  k.chain.forEach((b, n) => b.set(n < 4 ? [n, 0, 0, 0] : [0, 0, 1, 0], 4 * i))
}

/** A leaf: a bit of a frond, a short ribbon folded along its midrib, flat (its root at its middle). */
function leaf(): Geometry {
  const g: Geometry = { positions: [], normals: [], looks: [], indices: [] }
  for (let k = 0; k <= 2; k++) for (const u of [-1, 0, 1]) {
    const w = k === 1 ? 5 : 1
    g.positions.push(9 * (k - 1), u ? 1.5 : 0, u * w); g.normals.push(0, -1, 0); g.looks.push(PAINT.frond, u, 0, 0)
  }
  for (let k = 0; k < 2; k++) for (const c of [0, 1]) { const a = 3 * k + c; g.indices.push(a, a + 3, a + 1, a + 1, a + 3, a + 4) }
  return g
}
