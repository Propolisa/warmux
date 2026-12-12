// Palms' tops falling apart (flora-mesh.ts's breaks, on a map whose script
// has a physics world: physics.ts). A top is three rigid bodies, Havok's:
// its trunk in two pieces and its crown, jointed until a hard knock parts
// them; they fall, bounce, roll down the slopes and come to rest on the
// solid as it is near them (patches of its top, made again as blasts change
// it), never before the play plane (its wall). A crown turns only in the
// view's plane (its fronds as deep as they stood: none come nearer), a trunk
// every way. The rest is cheap: as a crown is knocked its fronds crumple
// (the vertex shader, flora.glsl) and shed leaves (a few flakes: gravity,
// drag, a flutter; no bodies). A wreck at rest lies a while, then shrinks
// away; a blast near it knocks it again. All local to the page.
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { PhysicsBody } from '@babylonjs/core/Physics/v2/physicsBody.js'
import { PhysicsShapeBox, PhysicsShapeCapsule, type PhysicsShape } from '@babylonjs/core/Physics/v2/physicsShape.js'
import { BallAndSocketConstraint, LockConstraint, type PhysicsConstraint } from '@babylonjs/core/Physics/v2/physicsConstraint.js'
import { PhysicsEventType, PhysicsMotionType } from '@babylonjs/core/Physics/v2/IPhysicsEnginePlugin.js'
import { hash01 } from './generators'
import { PAINT, PALM, spine, type Geometry, type Plant } from './flora'
import { UNIT, WALL, type Physics } from './physics'

/** A kind's mesh drawn as thin instances (flora-mesh.ts makes them): its buffers, written in place. */
export type Instanced = { mesh: Mesh; matrices: Float32Array; inst: Float32Array }

export type Wrecks = {
  /** The world they fall in (the script's, once there): till then, none fall. */
  use(physics: Physics): void
  /** A palm's top falls apart: `shape` the palm's matrix, `com` its top's centre of mass (image pixels), thrown at `v`
   *  (pixels/s) turning at `spin` (radians/s, as the view turns); false if it cannot (no world, WRECKS falling). */
  fall(p: Plant, shape: Matrix, com: Vector3, v: Vector3, spin: number): boolean
  /** The water's top (image pixels): what sinks under it goes. */
  water(y: number): void
  /** A blast: the ground near it made again where wrecks are, those near it knocked. */
  blast(x: number, y: number, radius: number): void
  /** Each frame, at game time `t` (seconds). */
  update(t: number): void
  dispose(): void
}

/** Wrecks at once (3 bodies each); leaves at once; a wreck's times (s): falling at most, lying, shrinking away. */
const WRECKS = 4, LEAVES = 40, FALL = 8, LIE = 6, VANISH = 0.8
/** A knock (how much it changes a piece's speed, pixels/s) that parts the trunk, the crown from it; crumples a crown fully;
 *  sheds a leaf. */
const PART = 260, PART_CROWN = 360, CRUMPLE = 500, SHED = 70
/** At rest: slower than this (pixels/s; radians/s) so long (s). */
const STILL = 15, STILL_SPIN = 0.4, STILL_FOR = 0.5
/** The ground's patches: this far either side of a fall (pixels), sampled so finely. */
const REACH = 400, GRID = 8
/** A leaf's fall: its drag (1/s), its flutter (pixels/s), its life (s). */
const DRAG = 3, FLUTTER = 60, LIFE = 3

type Piece = { node: TransformNode; body: PhysicsBody; local: Matrix; from: Vector3; mass: number }
type Wreck = { slot: number; pieces: Piece[]; joints: (PhysicsConstraint | null)[]; from: number; still: number; rest: number; crumple: number; scale: number }
type Leaf = { at: Vector3; v: Vector3; turn: Vector3; spin: Vector3; from: number; size: number; lying: boolean }

/** `make` a kind for each of a palm's `pieces` (flora.ts palm()'s) and one for its leaves; `solid` the ground (dug holes
 *  out), as deep as `depth`, as high as `height` (image pixels). */
export function createWrecks(make: (name: string, g: Geometry, n: number) => Instanced, pieces: Geometry[],
  solid: (x: number, y: number, z: number) => boolean, depth: number, height: number, seed: number): Wrecks {
  const kinds = pieces.map((g, k) => make(`palm-piece-${k}`, g, WRECKS)), leafKind = make('leaf', leaf(), LEAVES)
  let physics: Physics | null = null, wrecks: Wreck[] = [], leaves: (Leaf | null)[] = Array(LEAVES).fill(null)
  let clock = 0, salt = 0, sea = Infinity, fresh: [number, number][] = [] // (ground patches made since their ground last changed)
  const knocks: { w: Wreck; k: number; dv: number }[] = []
  const random = () => hash01(seed * 7919 + ++salt)
  const tmp = new Vector3(), m = new Matrix()

  /** The solid's top at (x, z): the first y down that is in it (null: none). */
  const top = (x: number, z: number) => {
    let y = 0
    while (y < height && !solid(x, y, z)) y += 6
    if (y >= height) return null
    for (let lo = y - 6, n = 0; n < 3; n++) { const mid = (lo + y) / 2; if (solid(x, mid, z)) y = mid; else lo = mid }
    return y
  }
  const ground = (x0: number, x1: number) => {
    physics!.terrain(x0, x1, 0, depth, top, GRID)
    for (const r of fresh.filter((r) => r[1] > x0 && r[0] < x1)) { x0 = Math.min(x0, r[0]); x1 = Math.max(x1, r[1]); fresh.splice(fresh.indexOf(r), 1) }
    fresh.push([x0, x1])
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
    body.setLinearDamping(0.05)
    body.setAngularDamping(0.4)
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
  }

  /** A knocked crown: crumpled more, some leaves shed where it is, flung as it goes. */
  const shed = (w: Wreck, count: number) => {
    const c = w.pieces[2], at = physics!.image(c.node.position)
    c.body.getLinearVelocityToRef(tmp)
    for (let n = 0; n < count; n++) {
      const free = leaves.indexOf(null), slot = free >= 0 ? free : leaves.reduce((a, l, i) => (l!.from < leaves[a]!.from ? i : a), 0)
      leaves[slot] = {
        at: at.add(new Vector3((random() - 0.5) * 80 * w.scale, (random() - 0.7) * 40 * w.scale, random() * 20)),
        v: new Vector3(0.4 * UNIT * tmp.x + (random() - 0.5) * 240, -0.4 * UNIT * tmp.y - 60 - 140 * random(), 0),
        turn: new Vector3(random() * 6, random() * 6, random() * 6), spin: new Vector3(random() * 8 - 4, random() * 8 - 4, random() * 8 - 4),
        from: clock, size: w.scale * (0.8 + 0.5 * random()), lying: false,
      }
    }
  }

  return {
    use(world) {
      physics = world
      world.box(world.width / 2, world.height / 2, depth + 1000, 3 * world.width, 3 * world.height, 2000) // (behind the solid: none roll off its back)
    },
    water(y) { sea = y },
    fall(p, shape, com, v, spin) {
      const slot = [...Array(WRECKS).keys()].find((s) => !wrecks.some((w) => w.slot === s))
      if (!physics || slot === undefined) return false
      if (!fresh.some(([x0, x1]) => x0 <= com.x - REACH / 2 && x1 >= com.x + REACH / 2)) ground(com.x - REACH, com.x + REACH)
      const world = physics, at = (q: number[], g = shape) => Vector3.TransformCoordinates(new Vector3(...q), g)
      const w: Wreck = { slot, pieces: [], joints: [], from: clock, still: 0, rest: 0, crumple: 0, scale: p.scale }
      // The trunk's pieces: capsules along its axis; the crown: a box as wide as its fronds reach, as deep (a little less).
      const r = 9 * p.scale, cut = [PALM.snap, PALM.split, PALM.segments].map((s) => at(spine(s / PALM.segments)))
      for (const k of [0, 1]) {
        const a = cut[k], b = cut[k + 1], c = a.add(b).scale(0.5), ends = [a, b].map((e) => e.subtract(c))
        const capsule = new PhysicsShapeCapsule(...(ends.map((e) => world.world(e.x, e.y, e.z)) as [Vector3, Vector3]), r / UNIT, world.scene)
        w.pieces.push(piece(w, k, shape, c, capsule, r + Math.abs(ends[0].z)))
      }
      const crown = Matrix.Translation(...(spine(1) as [number, number, number])).multiply(shape), g = pieces[2]
      const lo = new Vector3(Infinity, Infinity, Infinity), hi = lo.negate()
      for (let i = 0; i < g.positions.length; i += 3) { const q = at([g.positions[i], g.positions[i + 1], g.positions[i + 2]], crown); lo.minimizeInPlace(q); hi.maximizeInPlace(q) }
      const size = hi.subtract(lo).multiplyByFloats(0.6, 0.6, 0.9)
      const box = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), size.scale(1 / UNIT), world.scene)
      w.pieces.push(piece(w, 2, crown, lo.add(hi).scale(0.5), box, size.z / 2))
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
      fresh = fresh.filter(([x0, x1]) => x1 < x - radius || x0 > x + radius)
      const reach = 4 * radius + 140
      const near = wrecks.filter((w) => w.pieces.some((q) => Math.abs(physics!.image(q.node.position).x - x) < reach + REACH / 2))
      if (near.length) ground(x - REACH, x + REACH)
      for (const w of near) for (const q of w.pieces) {
        const at = physics!.image(q.node.position), d = Math.hypot(at.x - x, at.y - y) - radius
        if (d > reach) continue
        const away = at.subtract(new Vector3(x, y, at.z)).normalize(), dv = 500 * (1 - Math.max(0, d) / reach)
        q.body.applyImpulse(physics!.world(away.x, away.y - 0.5, 0).scale(dv * q.mass), q.node.position)
        Object.assign(w, { rest: 0, still: 0, from: clock })
      }
    },
    update(t) {
      const dt = Math.max(0, t - clock)
      clock = t
      if (!physics) return
      physics.step(t, wrecks.some((w) => !w.rest))
      for (const { w, k, dv } of knocks.splice(0)) {
        if (!wrecks.includes(w)) continue
        if (dv > PART && k < 2 && w.joints[0]) { w.joints[0].dispose(); w.joints[0] = null }
        if (dv > PART_CROWN && k > 0 && w.joints[1]) { w.joints[1].dispose(); w.joints[1] = null }
        if (k === 2) { w.crumple = Math.min(1, w.crumple + dv / CRUMPLE); shed(w, Math.min(6, Math.floor(dv / SHED))) }
      }
      wrecks = wrecks.filter((w) => {
        if (!w.rest) {
          const still = w.pieces.every((q) => {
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
        w.pieces.forEach((q, k) => {
          physics!.placed(q.node, q.local, q.from, m)
          if (shrink < 1) { const c = physics!.image(q.node.position); m.multiplyToRef(Matrix.Translation(-c.x, -c.y, -c.z).multiply(Matrix.Scaling(shrink, shrink, shrink)).multiply(Matrix.Translation(c.x, c.y, c.z)), m) }
          m.copyToArray(kinds[k].matrices, 16 * w.slot)
        })
        kinds[2].inst[4 * w.slot + 2] = w.crumple
        if (shrink > 0) return true
        drop(w)
        return false
      })
      for (const k of kinds) { k.mesh.thinInstanceBufferUpdated('matrix'); k.mesh.thinInstanceBufferUpdated('floraInst') }
      // The leaves: flakes, falling slowly, fluttering, turning; lying where they land; gone after LIFE.
      leaves.forEach((l, i) => {
        if (l && !l.lying) {
          l.v.y += 700 * dt
          l.v.scaleInPlace(Math.exp(-DRAG * dt))
          l.at.addInPlace(l.v.scale(dt)).addInPlaceFromFloats(FLUTTER * Math.sin(7 * (t - l.from) + 5 * l.size) * dt, 0, 0)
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
