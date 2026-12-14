// The cheap solver (physics.ts): particles and links, in the image's frame
// (pixels, y down), position-based (verlet). A trunk segment is a rigid
// triangle of particles (its axis' ends and a side point), so that it
// tumbles as a box does; segments are joined at their ends by springy
// links that bend and spring back, breaking only when strained past their
// strength (a blast, a hard landing). The root segment is held at its foot
// and sprung upright toward where it stood. A frond is a ribbon: two rails
// of particles, rungs, shear and bending links, its foot held on the
// crown, its first rung pulled toward its shape (limp once knocked loose):
// it bends, droops and flops. At medium its ribbon has only a foot and a
// tip (a hinged plane); at high (without WebGPU) four rungs. Particles land
// on the ground (rubbing), never before the play plane's wall nor behind
// the solid's back. A palm's particles are made as it breaks.
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { AIR, blasted, GRAVITY, holds, SAIL, shake, STEP, STEPS, thrust, trunkHolds, WALL, type Break, type Falling, type Ground, type World, type Wreck } from './physics'

/** Iterations a step; a resting particle's velocity kept along the ground (rubbing). */
const ITERATIONS = 6, RUB = 0.6
/** A frond particle's weight against a trunk's (its inverse mass, the trunk's 1). */
const LIGHT = 12
/** How far (pixels at scale 1) a joint between segments, a frond's foot, stretches before it breaks (else: holds). */
const JOINT = 6, FOOT = 9
/** Springiness (0 … 1 a step): a joint between segments; the root's pull upright (its foot held fast). */
const BEND_BACK = 0.7, ROOT = 0.6
/** A frond's links' stiffness (0 … 1 a step): its rungs and rails, shear, bending; its first rung's pull toward its shape. */
const RAIL = 1, SHEAR = 0.6, BEND = 0.5, HOLD = 0.6

type Link = { a: number; b: number; rest: number; stiff: number; limit: number; group: number }

/** Particles: positions, last positions, inverse masses, radii, drag; links between them, grouped (a group breaks as one). */
class Particles {
  readonly p: Vector3[] = []
  readonly old: Vector3[] = []
  readonly w: number[] = []
  readonly r: number[] = []
  readonly drag: number[] = []
  /** Rooted ones touch nothing (the stump: where it stands, held). */
  readonly rooted = new Set<number>()
  /** Each one's hardest landing (pixels/s) since last looked at. */
  readonly hit: number[] = []
  readonly links: Link[] = []
  readonly broken = new Set<number>()

  add(at: Vector3, w: number, r: number, drag = AIR): number {
    this.p.push(at.clone()); this.old.push(at.clone()); this.w.push(w); this.r.push(r); this.drag.push(drag); this.hit.push(0)
    return this.p.length - 1
  }
  link(a: number, b: number, stiff = 1, limit = Infinity, group = -1) {
    this.links.push({ a, b, rest: Vector3.Distance(this.p[a], this.p[b]), stiff, limit, group })
  }

  step(ground: Ground) {
    const d = new Vector3()
    this.p.forEach((p, i) => {
      if (!this.w[i]) return
      p.subtractToRef(this.old[i], d)
      this.old[i].copyFrom(p)
      p.addInPlace(d.scaleInPlace(this.drag[i])).addInPlaceFromFloats(0, GRAVITY * STEP * STEP, 0)
    })
    for (let n = 0; n < ITERATIONS; n++) {
      for (const l of this.links) {
        if (this.broken.has(l.group)) continue
        const a = this.p[l.a], b = this.p[l.b], wa = this.w[l.a], wb = this.w[l.b]
        b.subtractToRef(a, d)
        const length = d.length() || 1e-6, off = length - l.rest
        if (Math.abs(off) > l.limit) { this.broken.add(l.group); continue }
        d.scaleInPlace((l.stiff * off) / length / (wa + wb || 1))
        a.addInPlace(d.scale(wa)); b.subtractInPlace(d.scale(wb))
      }
      this.p.forEach((p, i) => { // (the walls, the ground: rubbing along it)
        if (!this.w[i] || this.rooted.has(i)) return
        const r = this.r[i]
        p.z = Math.min(ground.depth - r, Math.max(WALL + r, p.z))
        p.x = Math.min(ground.width, Math.max(0, p.x))
        const y = ground.top(p.x, p.z) - r
        if (p.y <= y) return
        const o = this.old[i]
        if (!n) this.hit[i] = Math.max(this.hit[i], (p.y - o.y) / STEP)
        p.y = y
        o.set(p.x + (o.x - p.x) * RUB, Math.max(o.y, p.y), p.z + (o.z - p.z) * RUB)
      })
    }
  }

  /** A blast: those within `reach` of (x, y) thrown (thrust). */
  push(x: number, y: number, reach: number, dv: number) {
    const v = new Vector3()
    this.p.forEach((p, i) => { if (this.w[i]) this.old[i].subtractInPlace(thrust(p, x, y, reach, dv, v).scaleInPlace(STEP)) })
  }
}

/** The verlet world of `palms` on `ground`: fronds as ribbons of so many rungs (2 at medium: a plane); stepped together. */
export function verlet(detail: 'high' | 'medium', _palms: Wreck[], ground: Ground): World {
  const rungs = detail === 'high' ? 4 : 2, falls: { advance(): void }[] = []
  let behind = 0
  return {
    fall(_, wreck, how) { const f = fall(wreck, how, ground, rungs); falls.push(f); return f },
    advance(dt) {
      behind = Math.min(behind + dt, STEPS * STEP)
      for (; behind >= STEP; behind -= STEP) for (const f of falls) f.advance()
    },
    dig() {}, // (the ground's top is looked at again by whoever made it)
    dispose() { falls.length = 0 },
  }
}

function fall(wreck: Wreck, how: Break, ground: Ground, rungs: number): Falling & { advance(): void } {
  const ps = new Particles(), s = wreck.scale
  const v = how.v.scale(STEP), turn = how.spin * STEP
  // Each segment: its axis' ends and a side point, rigid; joined to the next at its top, its bends and twists held.
  const segments = wreck.segments.map(({ at, axis, length, radius }) => {
    const side = Vector3.Cross(axis, Vector3.Forward()).normalize().scaleInPlace(radius)
    const ends = [at.subtract(axis.scale(length / 2)), at.add(axis.scale(length / 2)), at.add(side)]
    const [a, b, c] = ends.map((q, k) => ps.add(q, 1, k < 2 ? radius : 0.5 * radius))
    ps.link(a, b); ps.link(a, c); ps.link(b, c)
    return { a, b, c, rest: Matrix.Invert(frame(...basis(ps, a, b, c), Vector3.Zero(), new Matrix())) }
  })
  // Its joints (a group of links each, that breaks as one): where each is, which particles' landings shake it, its hold.
  const joints = segments.slice(1).map((q, k) => {
    const lo = segments[k]
    ps.link(lo.b, q.a, 1, JOINT * s, k) // (held at the joint; bent, it springs back)
    for (const [a, b] of [[lo.a, q.b], [lo.c, q.c], [lo.b, q.c], [lo.c, q.a]]) ps.link(a, b, BEND_BACK, JOINT * s, k)
    return { group: k, at: lo.b, landing: [lo.a, lo.b, lo.c, q.a, q.b, q.c], hold: trunkHolds(wreck.strength[k]), trunk: true }
  })
  // Its root: the foot held where it stood, the rest sprung upright toward it (gone when torn out).
  const root = segments[0]
  if (how.cut >= 0) {
    ps.link(root.a, ps.add(ps.p[root.a], 0, 0), 1)
    for (const q of [root.b, root.c]) ps.link(q, ps.add(ps.p[q], 0, 0), ROOT)
    ps.broken.add(how.cut)
    for (const q of segments.slice(0, how.cut + 1)) for (const i of [q.a, q.b, q.c]) ps.rooted.add(i)
  }
  // The fronds: two rails, foot on the crown (snapping off when wrenched), its first rung held toward its shape.
  const crown = segments[segments.length - 1]
  const fronds = wreck.fronds.map(({ points, side, width, strength }, f) => {
    const mid = Array.from({ length: rungs }, (_, r) => points[Math.round((r * (points.length - 1)) / (rungs - 1))])
    const rails = mid.map((m) => [-0.5, 0.5].map((u) => ps.add(m.add(side.scale(u * width)), LIGHT, 2, SAIL)))
    const group = 1000 + f
    rails.forEach(([a, b], r) => {
      ps.link(a, b, RAIL)
      if (r === 0) for (const q of [a, b]) for (const c of [crown.a, crown.b, crown.c]) ps.link(q, c, 1, FOOT * s, group)
      if (r === 1) for (const q of [a, b]) for (const c of [crown.a, crown.b]) ps.link(q, c, HOLD, Infinity, group)
      if (r + 1 < rungs) {
        const [c, d] = rails[r + 1]
        ps.link(a, c, RAIL); ps.link(b, d, RAIL); ps.link(a, d, SHEAR); ps.link(b, c, SHEAR)
      }
      if (r + 2 < rungs) { ps.link(a, rails[r + 2][0], BEND); ps.link(b, rails[r + 2][1], BEND) }
    })
    joints.push({ group, at: rails[0][0], landing: [], hold: holds(strength), trunk: false })
    return rails
  })
  // Above the cut, thrown as one: each particle as fast as its place on the whole turning about the centre of mass.
  const above = how.cut < 0 ? 0 : segments[how.cut + 1]?.a ?? ps.p.length
  ps.p.forEach((p, i) => { if (i >= above && ps.w[i]) ps.old[i].copyFrom(p).subtractInPlace(v).addInPlaceFromFloats(turn * (p.y - how.com.y), -turn * (p.x - how.com.x), 0) })

  let fastest = 0, knock = 0, crownV = new Vector3()
  const at = (i: number) => ps.p[i]
  return {
    advance() {
      ps.step(ground)
      for (const j of joints) if (j.landing.some((i) => ps.hit[i] > j.hold)) ps.broken.add(j.group)
      ps.hit.fill(0)
      const now = at(crown.a).subtract(ps.old[crown.a]).scaleInPlace(1 / STEP)
      knock = Math.max(knock, now.subtract(crownV).length()); crownV = now
      fastest = 0
      ps.p.forEach((p, i) => { if (ps.w[i]) fastest = Math.max(fastest, Vector3.Distance(p, ps.old[i]) / STEP) })
    },
    pose(k, out) {
      const { a, b, c, rest } = segments[k]
      const [x, y, z] = basis(ps, a, b, c)
      rest.multiplyToRef(frame(x, y, z, at(a).add(at(b)).scaleInPlace(0.5), out), out)
    },
    frond(f, chain, side) {
      const rails = fronds[f], mids = rails.map(([a, b]) => at(a).add(at(b)).scaleInPlace(0.5))
      for (let k = 0; k < 4; k++) {
        const u = (k / 3) * (mids.length - 1), i = Math.min(mids.length - 2, Math.floor(u))
        Vector3.LerpToRef(mids[i], mids[i + 1], u - i, chain[k])
      }
      side.setAll(0)
      for (const [a, b] of rails) side.addInPlace(at(b).subtract(at(a)))
      side.normalize()
    },
    speed: () => fastest,
    knock() { const k = knock; knock = 0; return k },
    push(x, y, reach, dv) {
      ps.push(x, y, reach, dv)
      for (const j of blasted(joints, (j) => shake(at(j.at), x, y, reach, dv))) ps.broken.add(j.group)
    },
  }
}

/** A segment's frame now: across, along its axis, and their normal (unit). */
function basis(ps: Particles, a: number, b: number, c: number): [Vector3, Vector3, Vector3] {
  const y = ps.p[b].subtract(ps.p[a]).normalize(), mid = ps.p[a].add(ps.p[b]).scaleInPlace(0.5)
  const x = ps.p[c].subtract(mid)
  x.subtractInPlace(y.scale(Vector3.Dot(x, y))).normalize()
  return [x, y, Vector3.Cross(x, y)]
}

/** A rotation (its rows the images of the rest frame's axes: `x`, `y`, `z`) and a move, as a Babylon matrix, into `out`. */
function frame(x: Vector3, y: Vector3, z: Vector3, at: Vector3, out: Matrix): Matrix {
  out.setRowFromFloats(0, x.x, x.y, x.z, 0)
  out.setRowFromFloats(1, y.x, y.y, y.z, 0)
  out.setRowFromFloats(2, z.x, z.y, z.z, 0)
  out.setRowFromFloats(3, at.x, at.y, at.z, 1)
  return out
}
