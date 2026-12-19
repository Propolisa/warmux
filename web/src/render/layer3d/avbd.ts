// The GPU solver (physics.ts): AVBD's (avbd-babylon, WebGPU), fetched only
// at high Quality where WebGPU is. One world for a solid's palms, built as
// the map loads: the ground (its surface as drawn, a heightfield of the
// solid's tops; each of its cells a crater's patch too, a static box kept
// aside, so a dig only turns a cell off and lays its patch on what is left:
// nothing allocated then), the play plane's wall before it and a wall a
// little behind it (what falls lies in sight), and every palm whole as it
// stands, its pieces touching nothing till it breaks: the root segment on
// an elastic joint to the ground, the segments on elastic joints (broken
// only by a blast, one a blast), the crown's fronds soft ribbons (two rails of
// points, springs along, across, diagonally and over every other rung, the
// foot jointed to the crown, breaking off when wrenched). A palm breaking
// is put where it stands now and thrown, its cut joint gone: nothing made
// then. Stepped by the library's fixed steps; the broken palms' poses read
// back after each frame's steps (a frame late at most: the steps go on
// while it reads). Slowed by the air as the verlet's are (impulses from the
// velocities read back). In metres (UNIT pixels each), y up.
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { AvbdScene3D, createSolverPipeline, type AvbdQuaternion, type AvbdRigid, type AvbdSolverPipeline, type AvbdSolverBackend, type AvbdTuple3 } from 'avbd-babylon'
import { AIR, blasted, GRAVITY, holds, SAIL, shake, STEP, STEPS, thrust, trunkHolds, UNIT, WALL, type Ground, type World, type Wreck } from './physics'

/** Collision groups: the ground collides with the pieces of a broken palm, nothing else with anything. */
const GROUND = 1, PIECE = 2
/** A trunk's segments that stand in the sand at its root, never touching the ground: the rest of a palm still on its root
 *  (shaken whole, or a stump) does, so a trunk that bends far rests on the sand instead of swinging through it. */
const ROOTED = 2
/** The ground's heightfield: its cells' width (pixels, the tops' own sampling), how many across the depth; a crater's patch's
 *  thickness under the surface (pixels: what falls never gets through). */
const CELL = 8, ROWS = 4, PATCH = 40
/** The heightfield's chunks' width (cells). */
const CHUNK = 16
/** A patch's size over its cell's: its neighbours' overlap, so a slope's patches leave no gap (to about 50°; steeper, the next
 *  ones' thickness under them closes it). */
const OVERLAP = 1.6
/** Friction, everywhere: sand grips. */
const FRICTION = 1.2
/** How far behind the play plane a palm may lie (pixels): no further, or it rolls down the solid's back out of sight. */
const KEEP = 60
/** The most steps run past the last read back (more: the GPU is behind). */
const LAG = 3 * STEPS
/** Masses (kg): a segment, the crown, a frond's point. */
const SEGMENT = 1.2, CROWN = 3, POINT = 0.04
/** A joint's springiness bent, the root's (N·m/rad): stiff enough that a trunk holds its own weight up (softer, the tallest
 *  buckle: the crown sinks below the foot). */
const BEND_BACK = 650, ROOT = 950
/** A frond foot's breaking force (N); springs' stiffness (N/m): rails and rungs, shear, bending, the first rung's hold. */
const FOOT = 3, RAIL = 400, SHEAR = 200, BEND = 120, HOLD = 150

type AvbdBodyEdit = { body: number; position: AvbdTuple3; rotation: AvbdQuaternion }

/** The GPU solver, its shaders compiled (the CPU's: the same world, for the tests). */
export async function createAvbd(backend: AvbdSolverBackend = 'webgpu'): Promise<{ world(palms: Wreck[], ground: Ground): World; dispose(): void }> {
  const pipeline = await createSolverPipeline({ backend })
  return { world: (palms, ground) => world(pipeline, palms, ground), dispose: () => pipeline.destroy() }
}

/** The image's frame to the world's, and back (points and velocities alike). */
const world3 = (v: Vector3): AvbdTuple3 => [v.x / UNIT, -v.y / UNIT, v.z / UNIT]

/** The ground's surface as a heightfield (y up, metres): its tops at every CELL pixels across, ROWS cells deep between the
 *  play plane's wall and `back`; its cells dug (their prisms off, their patches on), and a cell's new plane after a dig:
 *  undefined where its tops are as they were, null where nothing is left under it, else its patch's pose (its top face on the
 *  plane through its corners' tops, PATCH thick under them). */
export function heightfield(ground: Ground, back: number) {
  const columns = Math.ceil(ground.width / CELL) + 1, dz = (back - WALL) / ROWS
  const top = (i: number, j: number) => ground.top(Math.min(ground.width, i * CELL), WALL + j * dz)
  const heights = new Float32Array(columns * (ROWS + 1))
  for (let j = 0; j <= ROWS; j++) for (let i = 0; i < columns; i++) heights[j * columns + i] = -top(i, j) / UNIT
  const cells = (columns - 1) * ROWS, dug = new Uint8Array(cells)
  const n = new Vector3(), q = new Quaternion()
  function lower(i: number, j: number): { position: AvbdTuple3; rotation: AvbdQuaternion } | null | undefined {
    // (corners: their tops now, pixels down; those of the heightfield as made, kept, so a cell is redone only when it changes)
    let changed = false
    const t = [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]].map(([a, b]) => {
      const now = top(a, b), was = -heights[b * columns + a] * UNIT
      if (now > was + 0.5) changed = true
      return now
    })
    if (!changed && !dug[j * (columns - 1) + i]) return undefined
    if (Math.min(...t) >= ground.height - 0.5) return null
    // The plane: its slopes across and in depth (pixels down a pixel), its normal (y up), the box turned onto it.
    const sx = (t[1] + t[3] - t[0] - t[2]) / (2 * CELL), sz = (t[2] + t[3] - t[0] - t[1]) / (2 * dz)
    n.set(sx, 1, sz).normalize() // (y up: down-slopes flip)
    const angle = Math.acos(Math.min(1, n.y)), axis = new Vector3(n.z, 0, -n.x) // (up × n)
    if (axis.lengthSquared() > 1e-12) Quaternion.RotationAxisToRef(axis.normalize(), angle, q); else q.set(0, 0, 0, 1)
    const centre = new Vector3((i + 0.5) * CELL, (t[0] + t[1] + t[2] + t[3]) / 4, WALL + (j + 0.5) * dz)
    const at = world3(centre), down = PATCH / 2 / UNIT
    return { position: [at[0] - n.x * down, at[1] - n.y * down, at[2] - n.z * down], rotation: [q.x, q.y, q.z, q.w] }
  }
  return { columns, dz, heights, cells, dug, lower }
}

type Palm = {
  bodies: AvbdRigid[]; masses: number[]; drags: number[]
  /** The bodies' indices: its segments, its fronds' rails (pairs, foot to tip). */
  segments: number[]; fronds: number[][][]
  root: { slot: number }; welds: { slot: number }[]
  /** Its joints against a blast: their constraints, their hold, the bodies they are at. */
  joints: { constraints: { slot: number }[]; hold: number; at: number[]; joint?: number }[]
  /** Where its poses are in what is read back (−1: standing). */
  from: number; fastest: number; knock: number; crownV: Vector3 | null
}

function world(pipeline: AvbdSolverPipeline, palms: Wreck[], ground: Ground): World {
  const scene = new AvbdScene3D({ timeStep: STEP, iterations: 6, gravity: -GRAVITY / UNIT })
  const solid = { mass: 0 as const, friction: FRICTION, group: GROUND, collidesWith: PIECE }
  // The ground, the walls, a floor under the image.
  const back = Math.min(ground.depth, WALL + KEEP)
  const field = heightfield(ground, back)
  // (in chunks CHUNK cells across, each as deep as its own lowest top and a patch more: its prisms short, as the collision
  // search wants them, not reaching down to the image's bottom)
  const across = field.columns - 1, prisms: AvbdRigid[] = new Array(2 * field.cells)
  for (let i0 = 0; i0 < across; i0 += CHUNK) {
    const n = Math.min(CHUNK, across - i0), heights = new Float32Array((n + 1) * (ROWS + 1))
    for (let j = 0; j <= ROWS; j++) for (let i = 0; i <= n; i++) heights[j * (n + 1) + i] = field.heights[j * field.columns + i0 + i]
    const lowest = heights.reduce((a, h) => Math.min(a, h), Infinity)
    const chunk = scene.addHeightfield({ ...solid, heights, columns: n + 1, rows: ROWS + 1, spacing: [CELL / UNIT, field.dz / UNIT],
      origin: [i0 * CELL / UNIT, 0, WALL / UNIT], baseHeight: lowest - PATCH / UNIT })
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < n; i++) for (const b of [0, 1]) prisms[2 * (j * across + i0 + i) + b] = chunk.bodies[2 * (j * n + i) + b]
  }
  // (each kept in its cell, in the solid under it, touching nothing)
  const patches = Array.from({ length: field.cells }, (_, c) => {
    const i = c % across, j = Math.floor(c / across), z = WALL + (j + 0.5) * field.dz
    return scene.addBox([OVERLAP * CELL / UNIT, PATCH / UNIT, OVERLAP * field.dz / UNIT],
      { mass: 0, friction: FRICTION, group: 0, collidesWith: 0, position: world3(new Vector3((i + 0.5) * CELL, ground.top((i + 0.5) * CELL, z) + PATCH, z)) })
  })
  const wide = ground.width / UNIT + 4, mid = ground.width / 2 / UNIT, tall = ground.height / UNIT
  for (const z of [WALL / UNIT - 0.5, back / UNIT + 0.5]) scene.addBox([wide, 2 * tall, 1], { ...solid, position: [mid, -tall / 2, z] })
  scene.addBox([wide, 1, 4], { ...solid, position: [mid, -tall - 0.5, 0] })

  // Every palm, whole, touching nothing (till it breaks).
  const all: AvbdRigid[] = []
  const made = palms.map((wreck): Palm => {
    const bodies: AvbdRigid[] = [], masses: number[] = [], drags: number[] = []
    const add = (body: AvbdRigid, mass: number, drag = AIR) => { bodies.push(body); masses.push(mass); drags.push(drag); all.push(body); return bodies.length - 1 }
    const piece = { group: PIECE, collidesWith: 0, friction: FRICTION }
    const last = wreck.segments.length - 1, s = wreck.scale
    const segments = wreck.segments.map(({ at, length, radius }, k) => add(scene.addBox(
      (k === last ? [36 * s, Math.max(length, 26 * s), 26 * s] : [2 * radius, length, 2 * radius]).map((d) => d / UNIT) as unknown as AvbdTuple3,
      { ...piece, mass: k === last ? CROWN : SEGMENT, position: world3(at) }), k === last ? CROWN : SEGMENT))
    const body = (k: number) => bodies[segments[k]], offset = (to: Vector3, from: Vector3): AvbdTuple3 => world3(to.subtract(from))
    const foot = wreck.segments[0].at.subtract(wreck.segments[0].axis.scale(wreck.segments[0].length / 2))
    const root = scene.addJoint(null, body(0), world3(foot), offset(foot, wreck.segments[0].at), { angularStiffness: ROOT })
    const joints: Palm['joints'] = [], welds = wreck.segments.slice(1).map((q, k) => {
      const lo = wreck.segments[k], joint = lo.at.add(lo.axis.scale(lo.length / 2))
      const weld = scene.addJoint(body(k), body(k + 1), offset(joint, lo.at), offset(joint, q.at),
        { angularStiffness: BEND_BACK })
      joints.push({ constraints: [weld], hold: trunkHolds(wreck.strength[k]), at: [segments[k], segments[k + 1]], joint: k })
      return weld
    })
    const crown = body(last), centre = wreck.segments[last].at
    const fronds = wreck.fronds.map(({ points, side, width, strength }) => {
      const between = (at: Vector3) => { at.z = Math.min(back - 4, Math.max(WALL + 4, at.z)); return at } // (between the walls)
      const rails = points.map((m) => [-0.5, 0.5].map((u) => {
        const at = between(m.add(side.scale(u * width)))
        const point = scene.addPoint(world3(at), { mass: POINT, radius: 0.03, friction: FRICTION })
        Object.assign(point, piece)
        return { i: add(point, POINT, SAIL), at }
      }))
      const spring = (a: number, b: number, stiffness: number) => scene.addSpring(bodies[a], bodies[b], [0, 0, 0], [0, 0, 0], { stiffness, rest: -1 })
      const hold = { constraints: [] as { slot: number }[], hold: holds(strength), at: [rails[0][0].i] } // (foot and first rung: one)
      joints.push(hold)
      rails.forEach(([a, b], r) => {
        spring(a.i, b.i, RAIL)
        if (r === 0) for (const q of [a, b]) hold.constraints.push(scene.addJoint(crown, bodies[q.i], offset(q.at, centre), [0, 0, 0], { breakForce: FOOT * s, breakOnPull: true }))
        if (r === 1) for (const q of [a, b]) hold.constraints.push(scene.addSpring(crown, bodies[q.i], [0, 0, 0], [0, 0, 0], { stiffness: HOLD, rest: -1, breakForce: FOOT * s }))
        if (r + 1 < rails.length) {
          const [c, d] = rails[r + 1]
          spring(a.i, c.i, RAIL); spring(b.i, d.i, RAIL); spring(a.i, d.i, SHEAR); spring(b.i, c.i, SHEAR)
        }
        if (r + 2 < rails.length) { spring(a.i, rails[r + 2][0].i, BEND); spring(b.i, rails[r + 2][1].i, BEND) }
      })
      return rails.map(([a, b]) => [a.i, b.i])
    })
    return { bodies, masses, drags, segments, fronds, root, welds, joints, from: -1, fastest: Infinity, knock: 0, crownV: null }
  })
  const solver = scene.createSolver(pipeline, { bodyCapacity: scene.bodies.length, sleeping: true })

  // The broken palms' bodies' poses (8 floats a body: position, friction, rotation), as last read back, and the steps they
  // were read after; their velocities between the last two reads (m/s), and the steps between (the air's drag for them not
  // yet given: once a read, never again from stale velocities).
  let slots: number[] = [], poses: Float32Array = new Float32Array(0), velocities = new Float32Array(0), stepped = 0, readAt = 0, undragged = 0
  let reading: Promise<void> | null = null
  const broken = () => made.filter((p) => p.from >= 0)
  const read = () => {
    if (reading || !slots.length) return
    const at = stepped, wanted = slots.length
    reading = solver.readSelectedBodies(slots, { posesOnly: true }).then((next) => {
      if (wanted !== slots.length) return // (one broke meanwhile: read again)
      const dt = (at - readAt) * STEP
      undragged = at - readAt
      readAt = at
      for (const p of broken()) {
        p.fastest = 0
        for (let i = p.from; i < p.from + p.bodies.length; i++) {
          for (let c = 0; c < 3; c++) velocities[3 * i + c] = dt > 0 ? (next[8 * i + c] - poses[8 * i + c]) / dt : 0
          p.fastest = Math.max(p.fastest, Math.hypot(velocities[3 * i], velocities[3 * i + 1], velocities[3 * i + 2]) * UNIT)
        }
        const c = p.from + p.segments[p.segments.length - 1], v = new Vector3(velocities[3 * c], -velocities[3 * c + 1], velocities[3 * c + 2]).scaleInPlace(UNIT)
        if (p.crownV) p.knock = Math.max(p.knock, v.subtract(p.crownV).length())
        p.crownV = v
      }
      poses = next
    }).finally(() => { reading = null })
  }
  // Compiled now, as the map loads: a step (nothing broken: the palms only settle) and a read.
  solver.step()
  void solver.readSelectedBodies([0], { posesOnly: true })

  const q = new Quaternion(), p3 = new Vector3(), a = new Vector3(), b = new Vector3()
  const position = (i: number, out = new Vector3()) => out.set(poses[8 * i] * UNIT, -poses[8 * i + 1] * UNIT, poses[8 * i + 2] * UNIT)
  return {
    fall(n, wreck, how) {
      const palm = made[n]
      // Where it stands now, unturned (its pieces' motion is from here); above the cut, thrown as one, turning about its centre
      // of mass, touching the ground; below it, still, on its root.
      const places = [...wreck.segments.map((s) => s.at), ...palm.fronds.flatMap((rails, f) => rails.flatMap((_, r) => [-0.5, 0.5]
        .map((u) => wreck.fronds[f].points[r].add(wreck.fronds[f].side.scale(u * wreck.fronds[f].width)))))]
      places.forEach((at, k) => { if (k >= wreck.segments.length) at.z = Math.min(back - 4, Math.max(WALL + 4, at.z)) })
      const thrown = (k: number) => how.cut < 0 || k >= wreck.segments.length || k > how.cut
      solver.editBodies(palm.bodies.map((body, k) => {
        const at = places[k], v = thrown(k) ? how.v.add(new Vector3(-how.spin * (at.y - how.com.y), how.spin * (at.x - how.com.x), 0)) : Vector3.Zero()
        return { body, position: world3(at), rotation: [0, 0, 0, 1], linearVelocity: world3(v), angularVelocity: [0, 0, thrown(k) ? -how.spin : 0],
          group: PIECE, collidesWith: thrown(k) || k >= ROOTED ? GROUND : 0 }
      }))
      if (how.cut < 0) solver.disableConstraint(palm.root.slot)
      else if (how.cut < palm.welds.length) solver.disableConstraint(palm.welds[how.cut].slot)
      // Read back from now on (as it stands till then).
      palm.from = slots.length
      slots = slots.concat(palm.bodies.map((body) => solver.bodyIndex(body)))
      const more = new Float32Array(8 * slots.length); more.set(poses)
      places.forEach((at, k) => { more.set(world3(at), 8 * (palm.from + k)); more[8 * (palm.from + k) + 7] = 1 })
      poses = more
      const faster = new Float32Array(3 * slots.length); faster.set(velocities); velocities = faster
      const index = (k: number) => palm.from + k, cuts = [how.cut]
      return {
        pose(k, out) {
          // (the world's y flipped: a rotation's x and z turn the other way)
          const i = index(palm.segments[k])
          q.set(-poses[8 * i + 4], poses[8 * i + 5], -poses[8 * i + 6], poses[8 * i + 7])
          Matrix.ComposeToRef(Vector3.OneReadOnly, q, position(i, p3), out)
        },
        frond(f, chain, side) {
          side.setAll(0)
          palm.fronds[f].forEach(([i, j], r) => {
            position(index(i), a); position(index(j), b)
            a.addToRef(b, chain[r]).scaleInPlace(0.5)
            side.addInPlace(b.subtractInPlace(a))
          })
          side.normalize()
        },
        speed: () => palm.fastest,
        knock() { const k = palm.knock; palm.knock = 0; return k },
        push(x, y, reach, dv) {
          solver.editBodies(palm.bodies.map((body, k) => ({ body, impulse: world3(thrust(position(index(k), p3), x, y, reach, dv, a).scaleInPlace(palm.masses[k])) })))
          const at = (j: Palm['joints'][number]) => j.at.reduce((sum, k) => sum.addInPlace(position(index(k), p3)), new Vector3()).scaleInPlace(1 / j.at.length)
          for (const j of blasted(palm.joints, (j) => shake(at(j), x, y, reach, dv), cuts)) {
            for (const c of j.constraints.splice(0)) solver.disableConstraint(c.slot)
            if (j.joint !== undefined) solver.editBodies(palm.segments.slice(j.joint + 1).map((k) => ({ body: palm.bodies[k], group: PIECE, collidesWith: GROUND }))) // (loose: it lands)
          }
        },
      }
    },
    advance(dt) {
      // The air's drag for the steps the last read measured; this frame's steps, unless the GPU lags so far behind that more
      // would come back in a lurch (it slows instead); read back (if not still reading the last).
      if (undragged) {
        solver.editBodies(broken().flatMap((p) => p.bodies.map((body, k) => {
          const i = p.from + k, lost = p.masses[k] * (p.drags[k] ** undragged - 1)
          return { body, impulse: [velocities[3 * i] * lost, velocities[3 * i + 1] * lost, velocities[3 * i + 2] * lost] as AvbdTuple3 }
        })))
        undragged = 0
      }
      if (stepped - readAt < LAG) stepped += solver.advance(dt, { maxSubSteps: STEPS, maxFrameTime: STEPS * STEP })
      read()
    },
    dig(x, _y, radius) {
      // The cells whose tops the hole lowered: off, their patches laid on what is left (or off too, where nothing is).
      const edits: AvbdBodyEdit[] = [], off: number[] = [], on: number[] = [], last = field.columns - 2
      for (let i = Math.max(0, Math.floor((x - radius) / CELL) - 1); i <= Math.min(last, Math.ceil((x + radius) / CELL)); i++) {
        for (let j = 0; j < ROWS; j++) {
          const c = j * (field.columns - 1) + i, plane = field.lower(i, j)
          if (plane === undefined) continue
          if (!field.dug[c]) { field.dug[c] = 1; off.push(solver.bodyIndex(prisms[2 * c]), solver.bodyIndex(prisms[2 * c + 1])) }
          const patch = solver.bodyIndex(patches[c])
          if (plane) { edits.push({ body: patch, position: plane.position, rotation: plane.rotation }); on.push(patch) } else off.push(patch)
        }
      }
      if (edits.length) solver.editBodies(edits)
      if (off.length) solver.setFilters(off, off.map(() => 0), off.map(() => 0))
      if (on.length) solver.setFilters(on, on.map(() => GROUND), on.map(() => PIECE))
    },
    dispose() { solver.destroy() },
  }
}
