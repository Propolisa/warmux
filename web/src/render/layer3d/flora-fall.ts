// Palms' tops falling apart (flora-mesh.ts's breaks) in the script's physics
// (physics.ts: AVBD's on the GPU, or our verlet). A top is its trunk's
// segments, each a body, jointed until a blast or a hard landing breaks them
// apart, and its crown's fronds, soft: they bend, droop and flop as they
// land. The pieces tumble and come to rest on the solid (dug holes out),
// never before the play plane. Hard knocks of the crown shed leaves (a few
// flakes: gravity, drag, a sideways sway); the snap throws splinters (flakes
// too: spinning, bouncing). Each piece keeps the palm's scorch (flora.glsl's
// floraBurn: a cup's blast in its own frame, a frond's at its foot and
// tip, a leaf's all over). A wreck at rest lies a while,
// then shrinks away; a blast near it throws it again. Drawn as thin
// instances: one cup mesh for every segment, the fronds along their chains
// (flora.glsl), the flakes. All local to the page.
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { hash01 } from './generators'
import type { Scorch } from './flora-mesh'
import { cup, frondChain, frondChains, PAINT, PALM, spine, trunkRadius, type Geometry, type Plant } from './flora'
import { STEP, STEPS, type Falling, type Ground, type Physics, type Wreck } from './physics'

/** A kind's mesh drawn as thin instances (flora-mesh.ts makes them): its buffers, written in place; a chained one's
 *  chains (CHAIN's: its points 0 … 3, the first's w its width; the way across it). */
export type Instanced = { mesh: Mesh; matrices: Float32Array; inst: Float32Array; burns: Float32Array; chain: Float32Array[] }
export const CHAIN = ['floraC0', 'floraC1', 'floraC2', 'floraC3', 'floraSide']

export type Wrecks = {
  /** The script's physics (till then, none fall). */
  use(physics: Physics): void
  /** A palm's top falls apart: `shape` the palm's matrix, `com` its top's centre of mass (image pixels), thrown at `v`
   *  (pixels/s) turning at `spin` (radians/s, as the view turns), scorched by `scorch`; false if it cannot (no physics,
   *  WRECKS falling). */
  fall(p: Plant, shape: Matrix, com: Vector3, v: Vector3, spin: number, scorch: Scorch | null): boolean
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
/** A flake's fall: its drag (1/s), its sway (pixels/s, sideways only), what it keeps of its fall as it bounces (landing
 *  faster than BOUNCE, pixels/s); its life (s), gravity (pixels/s²). */
const LEAF = { drag: 4, flutter: 50, bounce: 0 }, SPLINTER = { drag: 0.6, flutter: 0, bounce: 0.5 }
const BOUNCE = 140, LIFE = 2.5, GRAVITY = 700
/** Splinters at once; so many a snap. */
const SPLINTERS = 36, SPLIT = 14

type Fall = { slot: number; falling: Falling; local: Matrix[]; start: number; still: number; rest: number
  scale: number; shed: number; shedAt: number; burnt: number; burntAt: number }
type Leaf = { at: Vector3; v: Vector3; turn: Vector3; spin: Vector3; from: number; size: number; lying: boolean }
/** A kind of flakes: its instances, each a flake or none, its fall (LEAF's). */
type Flakes = typeof LEAF & { kind: Instanced; flakes: (Leaf | null)[]; touched: boolean }

/** `make` the kinds (a segment's cup, the fronds' chains, the leaves); `solid` the ground (dug holes out), as deep as
 *  `depth`, as high as `height` (image pixels). */
export function createWrecks(make: (name: string, g: Geometry, n: number, chained?: boolean) => Instanced,
  solid: (x: number, y: number, z: number) => boolean, width: number, depth: number, height: number, seed: number): Wrecks {
  const cups = make('palm segment', cup(), WRECKS * SEGMENTS)
  const flakesOf = (name: string, g: Geometry, n: number, fall: typeof LEAF): Flakes =>
    ({ ...fall, kind: make(name, g, n), flakes: Array(n).fill(null), touched: false })
  const leaves = flakesOf('leaf', flake(PAINT.frond, 9, 5), LEAVES, LEAF), splinters = flakesOf('splinter', flake(PAINT.trunk, 8, 2.4), SPLINTERS, SPLINTER)
  const rest = frondChains(seed), fronds = make('fronds', frondChain(), WRECKS * FRONDS, true)
  for (let i = 0; i < WRECKS * FRONDS; i++) { hide(fronds, i); fronds.inst.set([0, 1, 0, 0], 4 * i) } // (unsquashed: the chain is as it is)
  fronds.mesh.thinInstanceBufferUpdated('floraInst')
  for (const a of CHAIN) fronds.mesh.thinInstanceBufferUpdated(a)
  let physics: Physics | null = null, wrecks: Fall[] = []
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

  /** A flake thrown from `at` at `v`, sized `size`, scorched `burnt` (0 … 1) at `burntAt`: into a free instance, else the oldest's. */
  const toss = (f: Flakes, at: Vector3, v: Vector3, size: number, burnt = 0, burntAt = -1e4) => {
    const free = f.flakes.indexOf(null), slot = free >= 0 ? free : f.flakes.reduce((a, l, i) => (l!.from < f.flakes[a]!.from ? i : a), 0)
    f.flakes[slot] = { at, v, size, from: clock, lying: false,
      turn: new Vector3(random() * 6, random() * 6, random() * 6), spin: new Vector3(random() * 16 - 8, random() * 16 - 8, random() * 16 - 8).scaleInPlace(f.bounce ? 2 : 0.5) }
    f.kind.inst.set([0, 1, burntAt, 0], 4 * slot); f.kind.burns.set([0, 0, 0, -burnt], 4 * slot)
    f.touched = true
  }
  /** A knocked crown's leaves, shed where it is, falling. */
  const shed = (w: Fall, count: number) => {
    if (count <= 0) return
    w.shed += count; w.shedAt = clock
    const at = crown(w)
    for (let n = 0; n < count; n++) {
      toss(leaves, at.add(new Vector3((random() - 0.5) * 80 * w.scale, (random() - 0.5) * 30 * w.scale, random() * 20)),
        new Vector3((random() - 0.5) * 160, -20 - 80 * random(), 0), w.scale * (0.8 + 0.5 * random()), w.burnt, w.burntAt)
    }
  }

  return {
    use(p) { physics = p },
    dig(x, radius) {
      for (let i = Math.max(0, Math.floor((x - radius) / GRID)); i <= Math.min(columns - 1, Math.ceil((x + radius) / GRID)); i++) scan(i, false)
    },
    water(y) { sea = y },
    fall(p, shape, com, v, spin, scorch) {
      const slot = [...Array(WRECKS).keys()].find((s) => !wrecks.some((w) => w.slot === s))
      if (!physics || slot === undefined) return false
      const { wreck, cups: local } = breakOff(p, shape, rest, com, v, spin, random)
      const falling = physics.solver.fall(wreck, ground)
      // Its scorch: a cup's blast in the cup's frame (as it broke off), a frond's at its foot and tip; its leaves the crown's.
      const t = scorch?.t ?? -1e4, burnt = (q: Vector3) => scorch ? Math.max(0, 1 - Math.hypot(q.x - scorch.x, q.y - scorch.y) / scorch.reach) : 0
      wreck.segments.forEach((s, k) => {
        const c = scorch ? Vector3.TransformCoordinates(new Vector3(scorch.x, scorch.y, 0), Matrix.Invert(local[k].multiply(Matrix.Translation(s.at.x, s.at.y, s.at.z)))) : Vector3.Zero()
        cups.inst.set([p.phase, 1, t, 0], 4 * (SEGMENTS * slot + k)) // (round: its bodies keep it behind the plane)
        cups.burns.set([c.x, c.y, c.z, scorch?.reach ?? 0], 4 * (SEGMENTS * slot + k))
      })
      wreck.fronds.forEach((f, k) => {
        fronds.inst.set([0, 1, t, 0], 4 * (FRONDS * slot + k))
        fronds.burns.set([burnt(f.points[0]), burnt(f.points[f.points.length - 1]), 0, 0], 4 * (FRONDS * slot + k))
      })
      for (const kind of [cups, fronds]) { kind.mesh.thinInstanceBufferUpdated('floraInst'); kind.mesh.thinInstanceBufferUpdated('floraBurn') }
      // Splinters from the snap (its side nearest the blast), thrown up and away from it.
      const snap = wreck.segments[0], at = snap.at.subtract(snap.axis.scale(snap.length / 2)), away = Math.sign(at.x - (scorch?.x ?? at.x - v.x)) || 1
      for (let n = 0; n < SPLIT; n++) {
        toss(splinters, at.add(new Vector3(away * snap.radius * random(), 0, (random() - 0.5) * 2 * snap.radius)),
          new Vector3(away * (60 + 300 * random()) + 0.3 * v.x, -180 - 320 * random(), 0), p.scale * (0.7 + 0.8 * random()))
      }
      wrecks.push({ slot, falling, local,
        start: clock, still: 0, rest: 0, scale: p.scale, shed: 0, shedAt: -1,
        burnt: wreck.fronds.reduce((a, f) => a + burnt(f.points[f.points.length - 1]), 0) / FRONDS, burntAt: t })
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
      // The flakes: falling (leaves slowly, fluttering), turning; bouncing (splinters), then lying where they land; gone
      // after LIFE.
      for (const f of [leaves, splinters]) {
        f.flakes.forEach((l, i) => {
          if (l && !l.lying) {
            l.v.y += GRAVITY * dt
            l.v.scaleInPlace(Math.exp(-f.drag * dt))
            l.at.addInPlace(l.v.scale(dt)).addInPlaceFromFloats(f.flutter * Math.sin(6 * (t - l.from) + 5 * l.size) * dt, 0, 0)
            l.turn.addInPlace(l.spin.scale(dt))
            if (solid(l.at.x, l.at.y, l.at.z)) {
              if (f.bounce && l.v.y > BOUNCE) { l.at.subtractInPlace(l.v.scale(dt)); l.v.set(0.7 * l.v.x, -f.bounce * l.v.y, 0); l.spin.scaleInPlace(-0.7) }
              else { l.lying = true; l.turn.x = l.turn.z = 0 }
            }
          }
          const s = l ? l.size * Math.min(1, Math.max(0, (LIFE - (t - l.from)) / 0.5)) : 0
          if (l && s <= 0) f.flakes[i] = null
          ;(l && s > 0 ? Matrix.Scaling(s, s, s).multiply(Matrix.RotationYawPitchRoll(l.turn.y, l.turn.x, l.turn.z)).multiply(Matrix.Translation(l.at.x, l.at.y, l.at.z)) : Matrix.Scaling(0, 0, 0))
            .copyToArray(f.kind.matrices, 16 * i)
        })
        f.kind.mesh.thinInstanceBufferUpdated('matrix')
        if (f.touched) { f.kind.mesh.thinInstanceBufferUpdated('floraInst'); f.kind.mesh.thinInstanceBufferUpdated('floraBurn'); f.touched = false }
      }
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

/** A flake: a short ribbon `2 × half` long, `width` wide at its middle (a fifth at its ends), folded along its midrib, flat
 *  (its root at its middle), in `paint`: a leaf (a bit of a frond), a splinter. */
function flake(paint: number, half: number, width: number): Geometry {
  const g: Geometry = { positions: [], normals: [], looks: [], indices: [] }
  for (let k = 0; k <= 2; k++) for (const u of [-1, 0, 1]) {
    const w = k === 1 ? width : width / 5
    g.positions.push(half * (k - 1), u ? 0.3 * width : 0, u * w); g.normals.push(0, -1, 0); g.looks.push(paint, u, 0, 0)
  }
  for (let k = 0; k < 2; k++) for (const c of [0, 1]) { const a = 3 * k + c; g.indices.push(a, a + 3, a + 1, a + 1, a + 3, a + 4) }
  return g
}
