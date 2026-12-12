// Palms' tops falling apart (flora-mesh.ts's breaks, on a map whose script
// has a physics world: physics.ts). A top is three rigid bodies, Havok's:
// its trunk in two pieces and its crown, jointed until a hard knock parts
// them; they fall, bounce, roll down the slopes and come to rest on the
// solid (chunks of its top, all made as the map loads, a dig's made again),
// never before the play plane (its wall). The crown is a small hub, turning
// only in the view's plane; a trunk turns every way. The rest is cheap:
// each frond is a chain of 4 points (verlet: gravity, damping, its lengths,
// pulled toward its shape about the hub, less so as knocks make it limp)
// that lands on the same ground, splays and droops, bends against it; hard
// knocks snap some off to fall free, and shed leaves (a few flakes:
// gravity, drag, a sideways sway). The vertex shader draws a frond along its
// chain (flora.glsl). Knocks count only when real, not as a wreck settles. A
// wreck at rest lies a while, then shrinks away; a blast near it knocks it
// again. All local to the page.
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { PhysicsBody } from '@babylonjs/core/Physics/v2/physicsBody.js'
import { PhysicsShapeBox, PhysicsShapeCapsule, type PhysicsShape } from '@babylonjs/core/Physics/v2/physicsShape.js'
import { BallAndSocketConstraint, LockConstraint, type PhysicsConstraint } from '@babylonjs/core/Physics/v2/physicsConstraint.js'
import { PhysicsEventType, PhysicsMotionType } from '@babylonjs/core/Physics/v2/IPhysicsEnginePlugin.js'
import { hash01 } from './generators'
import { frondChain, frondChains, PAINT, PALM, spine, type Geometry, type Plant } from './flora'
import { UNIT, WALL, type Physics } from './physics'

/** A kind's mesh drawn as thin instances (flora-mesh.ts makes them): its buffers, written in place; a chained one's
 *  chains (CHAIN's: its points 0 … 3, the first's w its width; the way across it). */
export type Instanced = { mesh: Mesh; matrices: Float32Array; inst: Float32Array; chain: Float32Array[] }
export const CHAIN = ['floraC0', 'floraC1', 'floraC2', 'floraC3', 'floraSide']

export type Wrecks = {
  /** The world they fall in (the script's, once there): till then, none fall. */
  use(physics: Physics): void
  /** A palm's top falls apart: `shape` the palm's matrix, `com` its top's centre of mass (image pixels), thrown at `v`
   *  (pixels/s) turning at `spin` (radians/s, as the view turns); false if it cannot (no world, WRECKS falling). */
  fall(p: Plant, shape: Matrix, com: Vector3, v: Vector3, spin: number): boolean
  /** The water's top (image pixels): what sinks under it goes. */
  water(y: number): void
  /** A hole dug (image pixels; replayed ones too): the ground's colliders there made again. */
  dig(x: number, radius: number): void
  /** A blast: the wrecks near it knocked, their fronds thrown. */
  blast(x: number, y: number, radius: number): void
  /** Each frame, at game time `t` (seconds). */
  update(t: number): void
  dispose(): void
}

/** Wrecks at once (3 bodies each); leaves at once; a wreck's times (s): falling at most, lying, shrinking away. */
const WRECKS = 4, LEAVES = 40, FALL = 6, LIE = 6, VANISH = 0.8
/** A knock (how much it changes a piece's speed, pixels/s) that parts the trunk, the crown from it; that makes the fronds
 *  limper (LIMP more: fully); that snaps fronds off (one each SNAP more, at most SNAPS); that sheds leaves (one each SHED
 *  more), at most so many a knock, so many a wreck, so often (s). Lesser ones (contacts as it settles) do nothing. */
const PART = 260, PART_CROWN = 360, KNOCK = 120, LIMP = 500, SNAP = 250, SNAPS = 3, SHED = 100, SHEDS = 3, SHED_MOST = 9, SHED_EVERY = 0.25
/** A frond's chain: its points' damping (a step: as it falls, once its hub rests), how much a step pulls it toward its
 *  shape (stiff, fully limp), gravity (pixels/s²), its step (s). */
const AIR = 0.96, CALM = 0.85, STIFF = 0.3, SAG = 0.05, GRAVITY = 700, STEP = 1 / 60
/** At rest: slower than this (pixels/s; radians/s) so long (s). A frond asleep (its hub at rest): slower than this so long. */
const STILL = 25, STILL_SPIN = 0.5, STILL_FOR = 0.4, NAP = 60, NAP_FOR = 0.3
/** The ground's colliders: chunks so wide, sampled so finely (pixels); a blast reaches wrecks so far from it. */
const CHUNK = 128, GRID = 8, REACH = 400
/** A leaf's fall: its drag (1/s: falling at most GRAVITY / DRAG), its sway (pixels/s, sideways only), its life (s). */
const DRAG = 4, FLUTTER = 50, LIFE = 2

type Piece = { node: TransformNode; body: PhysicsBody; local: Matrix; from: Vector3; mass: number }
type Frond = { at: Vector3[]; was: Vector3[]; lengths: number[]; side: Vector3; width: number; free: boolean; calm: number }
type Wreck = { slot: number; pieces: Piece[]; joints: (PhysicsConstraint | null)[]; fronds: Frond[]; from: number; still: number; rest: number
  limp: number; scale: number; shed: number; shedAt: number }
type Leaf = { at: Vector3; v: Vector3; turn: Vector3; spin: Vector3; from: number; size: number; lying: boolean }

/** `make` a kind for each of a palm's `pieces` (flora.ts palm()'s) and one for its leaves; `solid` the ground (dug holes
 *  out), as deep as `depth`, as high as `height` (image pixels). */
export function createWrecks(make: (name: string, g: Geometry, n: number, chained?: boolean) => Instanced, pieces: Geometry[],
  solid: (x: number, y: number, z: number) => boolean, depth: number, height: number, seed: number): Wrecks {
  const kinds = pieces.map((g, k) => make(`palm-piece-${k}`, g, WRECKS)), leafKind = make('leaf', leaf(), LEAVES)
  const rest = frondChains(seed), fronds = make('fronds', frondChain(), WRECKS * rest.length, true)
  for (let i = 0; i < WRECKS * rest.length; i++) { hide(fronds, i); fronds.inst.set([0, 1, 0, 0], 4 * i) } // (unsquashed: the chain is as it is)
  fronds.mesh.thinInstanceBufferUpdated('floraInst')
  for (const a of CHAIN) fronds.mesh.thinInstanceBufferUpdated(a)
  let physics: Physics | null = null, wrecks: Wreck[] = [], leaves: (Leaf | null)[] = Array(LEAVES).fill(null)
  let clock = 0, salt = 0, sea = Infinity
  const knocks: { w: Wreck; k: number; dv: number }[] = []
  const random = () => hash01(seed * 7919 + ++salt)
  const tmp = new Vector3(), m = new Matrix()

  // The ground's colliders: the solid's top sampled every GRID pixels (x) and depths (z), in chunks CHUNK wide, all made
  // with the world (as the map loads); a dig only takes, so its columns are looked at again from their top down, its
  // chunks made again.
  let tops = new Float32Array(0), columns = 0
  const depths = [...Array(Math.ceil(depth / GRID)).keys()].map((j) => j * GRID).concat(depth)
  /** The column at `x`, its tops from depth to depth looked for from `from` (each one's from the last: deeper is lower). */
  const scan = (i: number, fresh: boolean) => {
    const x = Math.min(physics!.width, i * GRID)
    let y = fresh ? 0 : tops[i * depths.length]
    if (Number.isNaN(y)) return // (none: a dig makes none)
    if (fresh) while (y < height && !solid(x, y + 8, 0)) y += 8 // (coarse, from the image's top)
    depths.forEach((z, j) => {
      if (!fresh) y = Math.max(y, tops[i * depths.length + j])
      while (y < height && !solid(x, y, z)) y += fresh ? 1 : 2 // (after a dig: down through its hole, coarser)
      tops[i * depths.length + j] = y < height ? y : NaN
    })
  }
  const top = (x: number, z: number) => {
    const y = tops[Math.round(x / GRID) * depths.length + Math.max(0, depths.findIndex((d) => d >= z))]
    return Number.isNaN(y) ? null : y
  }
  /** As `top`, but between the samples, in x and z (a smooth ground for the fronds): the image's bottom where none. */
  const surface = (x: number, z: number) => {
    const at = (i: number, j: number) => {
      const y = tops[Math.min(columns - 1, Math.max(0, i)) * depths.length + Math.min(depths.length - 1, Math.max(0, j))]
      return Number.isNaN(y) ? physics!.height : y
    }
    const i = Math.floor(x / GRID), j = Math.floor(z / GRID), u = x / GRID - i, v = Math.min(1, Math.max(0, z / GRID - j))
    return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
  }
  /** The chunks from x0 to x1 made (again): at once, or (`later`) one a frame (update). */
  const stale = new Set<number>()
  const chunk = (c: number) => {
    stale.delete(c)
    physics!.terrain(c * CHUNK, Math.min(physics!.width, (c + 1) * CHUNK), 0, depth, top, GRID)
  }
  const ground = (x0: number, x1: number, later = false) => {
    for (let c = Math.max(0, Math.floor(x0 / CHUNK)); c * CHUNK < Math.min(x1, physics!.width); c++) stale.add(c)
    if (!later) for (const c of [...stale]) chunk(c)
  }

  const piece = (w: Wreck, k: number, local: Matrix, from: Vector3, shape: PhysicsShape, front: number): Piece => {
    const world = physics!
    from.z = Math.max(from.z, WALL + front + 0.5) // (clear of the wall from the start)
    const node = new TransformNode('wreck', world.scene)
    node.position = world.world(from.x, from.y, from.z)
    node.rotationQuaternion = Quaternion.Identity()
    const body = new PhysicsBody(node, PhysicsMotionType.DYNAMIC, false, world.scene)
    shape.material = { friction: 0.8, restitution: 0.25 }
    body.shape = shape
    body.setLinearDamping(0.3)
    body.setAngularDamping(1) // (rolling resistance, as bark and fronds have)
    body.setCollisionCallbackEnabled(true)
    body.getCollisionObservable().add((e) => { if (e.type === PhysicsEventType.COLLISION_STARTED) knocks.push({ w, k, dv: (UNIT * e.impulse) / mass }) })
    const mass = body.getMassProperties().mass ?? 1
    return { node, body, local, from, mass }
  }
  const joint = (a: Piece, b: Piece, at: Vector3, make: typeof LockConstraint) => {
    const world = physics!, pivot = (p: Piece) => world.world(at.x - p.from.x, at.y - p.from.y, at.z - p.from.z)
    const j = new make(pivot(a), pivot(b), Vector3.Up(), Vector3.Up(), world.scene)
    a.body.addConstraint(b.body, j)
    j.isCollisionsEnabled = false
    return j
  }
  const drop = (w: Wreck) => {
    for (const j of w.joints) j?.dispose()
    for (const p of w.pieces) { p.body.shape?.dispose(); p.body.dispose(); p.node.dispose() }
    for (const k of kinds) { k.matrices.fill(0, 16 * w.slot, 16 * w.slot + 16); k.mesh.thinInstanceBufferUpdated('matrix') }
    w.fronds.forEach((_, f) => hide(fronds, w.slot * rest.length + f))
    for (const a of CHAIN) fronds.mesh.thinInstanceBufferUpdated(a)
  }

  /** A wreck's fronds, a frame (`steps` of STEP): pinned at the hub (those not snapped off), pulled toward their shape about
   *  it, falling, their lengths kept, held where on the ground, behind the wall, before the back; damped hard once the hub
   *  rests, and asleep once slow then. Their fastest point's speed. */
  const swing = (w: Wreck, steps: number) => {
    const hub = physics!.placed(w.pieces[2].node, w.pieces[2].local, w.pieces[2].from, new Matrix())
    const calm = w.pieces[2].body.getLinearVelocity().length() * UNIT < STILL, air = calm ? CALM : AIR
    let fastest = 0
    w.fronds.forEach((c, f) => {
      if (!calm) c.calm = 0
      if (c.calm > NAP_FOR) return // (asleep, its hub at rest)
      const shape = rest[f].points.map((q) => Vector3.TransformCoordinates(new Vector3(...q), hub))
      if (!c.free) c.side = Vector3.TransformNormal(new Vector3(...rest[f].side), hub).normalize()
      const pull = c.free ? 0 : STIFF + (SAG - STIFF) * w.limp, from = c.at.map((p) => p.clone())
      for (let n = 0; n < steps; n++) {
        c.at.forEach((p, i) => {
          if (i === 0 && !c.free) { c.was[0].copyFrom(p); p.copyFrom(shape[0]); return }
          const v = p.subtract(c.was[i])
          c.was[i].copyFrom(p)
          p.addInPlace(v.scaleInPlace(air)).addInPlaceFromFloats(0, GRAVITY * STEP * STEP, 0)
          p.addInPlace(shape[i].subtract(p).scaleInPlace(pull * (1 - i / 6)))
        })
        for (let k = 0; k < 3; k++) {
          for (let i = 0; i < 3; i++) { // (the lengths: both ends move, a pinned foot not)
            const a = c.at[i], b = c.at[i + 1], d = b.subtract(a), l = d.length() || 1, e = (l - c.lengths[i]) / l
            const share = i === 0 && !c.free ? 1 : 0.5
            b.subtractInPlace(d.scale(e * share))
            if (share < 1) a.addInPlace(d.scale(e * 0.5))
          }
          c.at.forEach((p, i) => { // (behind the wall, before the back, on the ground)
            if (i === 0 && !c.free) return
            p.z = Math.min(depth, Math.max(WALL + 1, p.z))
            const y = surface(p.x, p.z)
            if (p.y > y) { p.y = y; c.was[i].copyFrom(p) } // (on the ground: held)
          })
        }
      }
      let quickest = 0
      if (steps) c.at.forEach((p, i) => { quickest = Math.max(quickest, Vector3.Distance(p, from[i]) / (steps * STEP)) })
      if (calm) c.calm = quickest < NAP ? c.calm + steps * STEP : 0
      fastest = Math.max(fastest, quickest)
    })
    return fastest
  }
  /** A wreck's fronds into their buffers, shrunk by `shrink` toward the hub. */
  const drawFronds = (w: Wreck, shrink: number) => {
    const c0 = physics!.image(w.pieces[2].node.position)
    w.fronds.forEach((c, f) => {
      const i = w.slot * rest.length + f
      c.at.forEach((p, k) => {
        const q = shrink < 1 ? Vector3.Lerp(c0, p, shrink) : p
        fronds.chain[k].set([q.x, q.y, q.z, k ? 0 : c.width * shrink], 4 * i)
      })
      fronds.chain[4].set([c.side.x, c.side.y, c.side.z, 0], 4 * i)
    })
  }

  /** A knocked crown's leaves, shed where it is, a little of its speed theirs (never upward), falling. */
  const shed = (w: Wreck, count: number) => {
    if (count <= 0) return
    w.shed += count; w.shedAt = clock
    const c = w.pieces[2], at = physics!.image(c.node.position)
    c.body.getLinearVelocityToRef(tmp)
    for (let n = 0; n < count; n++) {
      const free = leaves.indexOf(null), slot = free >= 0 ? free : leaves.reduce((a, l, i) => (l!.from < leaves[a]!.from ? i : a), 0)
      leaves[slot] = {
        at: at.add(new Vector3((random() - 0.5) * 80 * w.scale, (random() - 0.5) * 30 * w.scale, random() * 20)),
        v: new Vector3(0.3 * UNIT * tmp.x + (random() - 0.5) * 120, Math.max(0, -0.3 * UNIT * tmp.y) + 20 + 60 * random(), 0),
        turn: new Vector3(random() * 6, random() * 6, random() * 6), spin: new Vector3(random() * 8 - 4, random() * 8 - 4, random() * 8 - 4),
        from: clock, size: w.scale * (0.8 + 0.5 * random()), lying: false,
      }
    }
  }

  return {
    use(world) {
      physics = world
      world.box(world.width / 2, world.height / 2, depth + 1000, 3 * world.width, 3 * world.height, 2000) // (behind the solid: none roll off its back)
      columns = Math.ceil(world.width / GRID) + 1
      tops = new Float32Array(columns * depths.length)
      for (let i = 0; i < columns; i++) scan(i, true)
      ground(0, world.width)
      // A fall, unseen, a few steps of it: the first one's bodies, joints and contacts cost the most (made ready now).
      const p: Plant = { x: world.width / 2, y: 0, z: depth / 2, yaw: 0, scale: 1, lean: 0, squash: 1, phase: 0, variant: 0 }
      if (this.fall(p, Matrix.Translation(p.x, p.y, p.z), new Vector3(p.x, -150, p.z), Vector3.Zero(), 0)) {
        for (let n = 0; n <= 10; n++) world.step(n / 60, true)
        drop(wrecks.pop()!)
        knocks.length = 0
      }
    },
    dig(x, radius) {
      if (!physics) return
      for (let i = Math.max(0, Math.floor((x - radius) / GRID)); i <= Math.min(columns - 1, Math.ceil((x + radius) / GRID)); i++) scan(i, false)
      ground(x - radius - GRID, x + radius + GRID, true)
    },
    water(y) { sea = y },
    fall(p, shape, com, v, spin) {
      const slot = [...Array(WRECKS).keys()].find((s) => !wrecks.some((w) => w.slot === s))
      if (!physics || slot === undefined) return false
      const world = physics, at = (q: number[], g = shape) => Vector3.TransformCoordinates(new Vector3(...q), g)
      const w: Wreck = { slot, pieces: [], joints: [], fronds: [], from: clock, still: 0, rest: 0, limp: 0, scale: p.scale, shed: 0, shedAt: -1 }
      // The trunk's pieces: capsules along its axis; the crown's hub: a small box at its foot (its fronds chains).
      const r = 9 * p.scale, cut = [PALM.snap, PALM.split, PALM.segments].map((s) => at(spine(s / PALM.segments)))
      for (const k of [0, 1]) {
        const a = cut[k], b = cut[k + 1], c = a.add(b).scale(0.5), ends = [a, b].map((e) => e.subtract(c))
        const capsule = new PhysicsShapeCapsule(...(ends.map((e) => world.world(e.x, e.y, e.z)) as [Vector3, Vector3]), r / UNIT, world.scene)
        w.pieces.push(piece(w, k, shape, c, capsule, r + Math.abs(ends[0].z)))
      }
      const crown = Matrix.Translation(...(spine(1) as [number, number, number])).multiply(shape)
      const size = new Vector3(36, 26, 26 * p.squash).scaleInPlace(p.scale)
      const box = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), size.scale(1 / UNIT), world.scene)
      w.pieces.push(piece(w, 2, crown, cut[2].clone(), box, size.z / 2))
      w.fronds = rest.map((r) => {
        const at = r.points.map((q) => Vector3.TransformCoordinates(new Vector3(...q), crown))
        return { at, was: at.map((q) => q.subtract(v.scale(STEP))), lengths: at.slice(1).map((q, i) => Vector3.Distance(q, at[i])),
          side: Vector3.TransformNormal(new Vector3(...r.side), crown).normalize(), width: r.width * p.scale, free: false, calm: 0 }
      })
      w.pieces[2].body.setMassProperties({ inertia: new Vector3(0, 0, w.pieces[2].body.getMassProperties().inertia!.z), inertiaOrientation: Quaternion.Identity() })
      w.joints = [joint(w.pieces[0], w.pieces[1], cut[1], LockConstraint), joint(w.pieces[1], w.pieces[2], cut[2], BallAndSocketConstraint)]
      // Thrown as one: each piece as fast as its place on the whole turning about the centre of mass.
      const turn = new Vector3(0, 0, -spin)
      for (const q of w.pieces) {
        q.body.setLinearVelocity(world.world(v.x, v.y, 0).add(Vector3.Cross(turn, world.world(q.from.x - com.x, q.from.y - com.y, 0))))
        q.body.setAngularVelocity(turn.add(q === w.pieces[2] ? Vector3.Zero() : new Vector3(random() - 0.5, random() - 0.5, 0)))
      }
      kinds.forEach((k) => k.inst.set([p.phase, p.squash, 0, 0], 4 * slot))
      wrecks.push(w)
      return true
    },
    blast(x, y, radius) {
      const reach = Math.min(REACH, 4 * radius + 140)
      for (const w of wrecks) for (const q of w.pieces) {
        const at = physics!.image(q.node.position), d = Math.hypot(at.x - x, at.y - y) - radius
        if (d > reach) continue
        const away = at.subtract(new Vector3(x, y, at.z)).normalize(), dv = 500 * (1 - Math.max(0, d) / reach)
        q.body.applyImpulse(physics!.world(away.x, away.y - 0.5, 0).scale(dv * q.mass), q.node.position)
        Object.assign(w, { rest: 0, still: 0, from: clock })
        if (q !== w.pieces[2]) continue
        knocks.push({ w, k: 2, dv }) // (the crown: its fronds limper, some snapped off, leaves shed)
        for (const c of w.fronds) {
          c.calm = 0
          c.was.forEach((was, i) => { if (i || c.free) was.subtractInPlace(away.add(new Vector3(0, -0.5, random() - 0.5)).scale(dv * STEP * (0.5 + random()))) })
        }
      }
    },
    update(t) {
      const dt = Math.max(0, t - clock)
      clock = t
      if (!physics) return
      const next = stale.values().next()
      if (!next.done) chunk(next.value)
      physics.step(t, wrecks.some((w) => !w.rest))
      for (const { w, k, dv } of knocks.splice(0)) {
        if (!wrecks.includes(w)) continue
        if (dv > PART && k < 2 && w.joints[0]) { w.joints[0].dispose(); w.joints[0] = null }
        if (dv > PART_CROWN && k > 0 && w.joints[1]) { w.joints[1].dispose(); w.joints[1] = null }
        if (k !== 2 || w.rest || dv < KNOCK) continue
        w.limp = Math.min(1, w.limp + (dv - KNOCK) / LIMP)
        const held = w.fronds.filter((c) => !c.free)
        for (let n = Math.min(SNAPS, Math.floor((dv - KNOCK) / SNAP)); n > 0 && held.length; n--) held.splice(Math.floor(random() * held.length), 1)[0].free = true
        if (clock - w.shedAt > SHED_EVERY) shed(w, Math.min(SHEDS, SHED_MOST - w.shed, Math.floor((dv - KNOCK) / SHED)))
      }
      const steps = Math.min(4, Math.round(dt / STEP))
      wrecks = wrecks.filter((w) => {
        if (!w.rest) {
          const swaying = swing(w, steps) > STILL
          const still = !swaying && w.pieces.every((q) => {
            q.body.getLinearVelocityToRef(tmp)
            if (tmp.length() * UNIT > STILL) return false
            q.body.getAngularVelocityToRef(tmp)
            return tmp.length() < STILL_SPIN
          })
          w.still = still ? w.still + dt : 0
          if (w.still > STILL_FOR || t - w.from > FALL) w.rest = t
        }
        if ((!w.rest || w.rest > t - LIE) && w.pieces.some((q) => physics!.image(q.node.position).y > sea)) w.rest = t - LIE // (sunk: going at once)
        const shrink = w.rest ? 1 - Math.min(1, Math.max(0, t - w.rest - LIE) / VANISH) : 1
        drawFronds(w, shrink)
        w.pieces.forEach((q, k) => {
          if (k >= kinds.length) return // (the hub: its fronds drawn)
          physics!.placed(q.node, q.local, q.from, m)
          if (shrink < 1) { const c = physics!.image(q.node.position); m.multiplyToRef(Matrix.Translation(-c.x, -c.y, -c.z).multiply(Matrix.Scaling(shrink, shrink, shrink)).multiply(Matrix.Translation(c.x, c.y, c.z)), m) }
          m.copyToArray(kinds[k].matrices, 16 * w.slot)
        })
        if (shrink > 0) return true
        drop(w)
        return false
      })
      for (const k of kinds) { k.mesh.thinInstanceBufferUpdated('matrix'); k.mesh.thinInstanceBufferUpdated('floraInst') }
      if (wrecks.length) for (const a of CHAIN) fronds.mesh.thinInstanceBufferUpdated(a)
      // The leaves: flakes, falling slowly, fluttering, turning; lying where they land; gone after LIFE.
      leaves.forEach((l, i) => {
        if (l && !l.lying) {
          l.v.y += 700 * dt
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
      if (physics) for (const w of wrecks) drop(w)
      wrecks = []
    },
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
