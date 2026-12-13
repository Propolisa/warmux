// The GPU solver (physics.ts): AVBD's (avbd-babylon, WebGPU), fetched only
// at high Quality where WebGPU is. A wreck falls in a world of its own,
// built as it breaks off: the ground (a heightfield of the solid's
// top, holes dug out), the play plane's wall before it and the solid's back
// behind it, its trunk's segments (boxes, welded until a weld's bending
// force passes its strength) and its fronds (soft ribbons: two rails of
// points, springs along, across, diagonally and over every other rung, the
// foot jointed to the crown, breaking off when wrenched). Its poses are read
// back after it steps, a frame late at most (a slow GPU still behind, the
// next steps are dropped: slower, never lagging); the world is dropped with
// the wreck. Slowed by the air as the verlet's are (impulses from the
// velocities read back). In metres (UNIT pixels each), y up.
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { AvbdScene3D, createSolverPipeline, type AvbdRigid, type AvbdSolverPipeline, type AvbdTuple3 } from 'avbd-babylon'
import { AIR, GRAVITY, holds, SAIL, shake, STEP, thrust, UNIT, WALL, type Falling, type Ground, type Solver, type Wreck } from './physics'

/** Collision groups: the ground collides with the rest, nothing else with each other. */
const GROUND = 1, PIECE = 2
/** The ground: sampled every so many pixels along x and in rows across its depth. */
const DX = 16, ROWS = 4
/** Friction, everywhere: sand grips (the solid's back is steep; what lands on it stays in sight, as the verlet's). */
const FRICTION = 1.2
/** How far behind the play plane a wreck may lie (pixels): no further, or it rolls down the solid's back out of sight. */
const KEEP = 60
/** Masses (kg): a segment, the crown, a frond's point. */
const SEGMENT = 1.2, CROWN = 3, POINT = 0.04
/** A weld's bending force that breaks it (N), at strength 0 (more up to 1); a frond foot's; springs' stiffness (N/m):
 *  rails and rungs, shear, bending, the first rung's hold on the crown. */
const WELD = 12, WELD_MORE = 40, FOOT = 3, RAIL = 400, SHEAR = 200, BEND = 120, HOLD = 150

/** The GPU solver, its shaders compiled (a small fall, unseen, stepped and read back). */
export async function createAvbd(): Promise<{ solver: Solver; dispose(): void }> {
  const pipeline = await createSolverPipeline({ backend: 'webgpu' })
  try {
    const v = Vector3.Zero(), up = new Vector3(0, -1, 0), at = (y: number) => new Vector3(200, y, 40)
    const warm = fall(pipeline, { v, spin: 0, com: at(-60), scale: 1, strength: [1],
      segments: [at(-20), at(-40)].map((c) => ({ at: c, axis: up, length: 20, radius: 9 })),
      fronds: [{ points: [-50, -55, -60, -65].map((y, k) => at(y).addInPlaceFromFloats(20 * k, 0, 0)), side: Vector3.Forward(), width: 10, strength: 1 }],
    }, { width: 400, height: 200, depth: 75, top: () => 0 })
    warm.advance(3)
    await warm.read()
    warm.dispose()
  } catch (err) {
    pipeline.destroy()
    throw err
  }
  return { solver: { fall: (w, ground) => fall(pipeline, w, ground) }, dispose: () => pipeline.destroy() }
}

/** The image's frame to the world's, and back (points and velocities alike). */
const world = (v: Vector3): AvbdTuple3 => [v.x / UNIT, -v.y / UNIT, v.z / UNIT]

function fall(pipeline: AvbdSolverPipeline, wreck: Wreck, ground: Ground): Falling & { read(): Promise<void> } {
  const scene = new AvbdScene3D({ timeStep: STEP, iterations: 6, gravity: -GRAVITY / UNIT })
  const piece = { group: PIECE, collidesWith: GROUND }
  // The ground, the wall before it, the solid's back behind it, a floor under the image.
  const x0 = 0, x1 = ground.width, columns = Math.ceil((x1 - x0) / DX) + 1
  const back = Math.min(ground.depth, WALL + KEEP), dz = (back - WALL) / (ROWS - 1), heights = new Float32Array(columns * ROWS)
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < columns; i++) heights[j * columns + i] = -ground.top(x0 + i * DX, WALL + j * dz) / UNIT
  const solid = { mass: 0 as const, friction: FRICTION, group: GROUND, collidesWith: PIECE }
  scene.addHeightfield({ heights, columns, rows: ROWS, spacing: [DX / UNIT, dz / UNIT], origin: [x0 / UNIT, 0, WALL / UNIT], ...solid })
  const wide = (x1 - x0) / UNIT + 4, mid = (x0 + x1) / 2 / UNIT, tall = ground.height / UNIT
  for (const z of [WALL / UNIT - 0.5, back / UNIT + 0.5]) scene.addBox([wide, 2 * tall, 1], { ...solid, position: [mid, -tall / 2, z] })
  scene.addBox([wide, 1, 4], { ...solid, position: [mid, -tall - 0.5, 0] })

  // Thrown as one: each body as fast as its place on the whole turning about the centre of mass.
  const velocity = (at: Vector3): AvbdTuple3 => world(wreck.v.add(new Vector3(-wreck.spin * (at.y - wreck.com.y), wreck.spin * (at.x - wreck.com.x), 0)))
  const spin: AvbdTuple3 = [0, 0, -wreck.spin]
  // Each body, its mass and its drag (as the verlet's: AVBD has none).
  const bodies: AvbdRigid[] = [], masses: number[] = [], drags: number[] = []
  const add = (body: AvbdRigid, mass: number, drag = AIR) => { bodies.push(body); masses.push(mass); drags.push(drag); return body }
  const last = wreck.segments.length - 1, s = wreck.scale
  const segments = wreck.segments.map(({ at, length, radius }, k) => add(scene.addBox(
    (k === last ? [36 * s, Math.max(length, 26 * s), 26 * s] : [2 * radius, length, 2 * radius]).map((d) => d / UNIT) as unknown as AvbdTuple3,
    { ...piece, mass: k === last ? CROWN : SEGMENT, friction: FRICTION, position: world(at), velocity: velocity(at), angularVelocity: spin }), k === last ? CROWN : SEGMENT))
  const offset = (to: Vector3, from: Vector3): AvbdTuple3 => world(to.subtract(from))
  // Its joints: each a constraint, its hold against a blast, and the body it is at (or between two).
  const joints: { constraints: { slot: number }[]; hold: number; at: number[] }[] = wreck.segments.slice(1).map((q, k) => {
    const lo = wreck.segments[k], joint = lo.at.add(lo.axis.scale(lo.length / 2))
    const weld = scene.addJoint(segments[k], segments[k + 1], offset(joint, lo.at), offset(joint, q.at),
      { angularStiffness: Infinity, breakForce: WELD + WELD_MORE * wreck.strength[k], breakOnPull: true })
    return { constraints: [weld], hold: holds(wreck.strength[k]), at: [k, k + 1] }
  })
  const crown = segments[last], centre = wreck.segments[last].at
  const fronds = wreck.fronds.map(({ points, side, width, strength }) => {
    const between = (at: Vector3) => { at.z = Math.min(back - 4, Math.max(WALL + 4, at.z)); return at } // (as the verlet's: between the walls)
    const rails = points.map((m) => [-0.5, 0.5].map((u) => {
      const at = between(m.add(side.scale(u * width))), point = add(scene.addPoint(world(at), { mass: POINT, radius: 0.03, friction: FRICTION }), POINT, SAIL)
      Object.assign(point, piece)
      point.velocityLin.set(velocity(at))
      return { point, at }
    }))
    const spring = (a: AvbdRigid, b: AvbdRigid, stiffness: number) => scene.addSpring(a, b, [0, 0, 0], [0, 0, 0], { stiffness, rest: -1 })
    const foot = { constraints: [] as { slot: number }[], hold: holds(strength), at: [bodies.indexOf(rails[0][0].point)] } // (foot and first rung: one)
    joints.push(foot)
    rails.forEach(([a, b], r) => {
      spring(a.point, b.point, RAIL)
      if (r === 0) for (const q of [a, b]) foot.constraints.push(scene.addJoint(crown, q.point, offset(q.at, centre), [0, 0, 0], { breakForce: FOOT * s, breakOnPull: true }))
      if (r === 1) for (const q of [a, b]) foot.constraints.push(scene.addSpring(crown, q.point, [0, 0, 0], [0, 0, 0], { stiffness: HOLD, rest: -1, breakForce: FOOT * s }))
      if (r + 1 < rails.length) {
        const [c, d] = rails[r + 1]
        spring(a.point, c.point, RAIL); spring(b.point, d.point, RAIL); spring(a.point, d.point, SHEAR); spring(b.point, c.point, SHEAR)
      }
      if (r + 2 < rails.length) { spring(a.point, rails[r + 2][0].point, BEND); spring(b.point, rails[r + 2][1].point, BEND) }
    })
    return rails.map(([a, b]) => [bodies.indexOf(a.point), bodies.indexOf(b.point)])
  })
  const solver = scene.createSolver(pipeline, { bodyCapacity: scene.bodies.length })
  const slots = bodies.map((b) => solver.bodyIndex(b))

  // The poses (8 floats a body: position, friction, rotation), as last read back, and the steps they were read after;
  // the velocities between the last two reads (m/s).
  let poses: Float32Array = new Float32Array(8 * bodies.length), stepped = 0, readAt = 0, reading: Promise<void> | null = null
  const velocities = new Float32Array(3 * bodies.length)
  bodies.forEach((b, i) => { poses.set(b.positionLin, 8 * i); poses[8 * i + 7] = 1 })
  let fastest = Infinity, knock = 0, crownV: Vector3 | null = null
  const position = (i: number, out = new Vector3()) => out.set(poses[8 * i] * UNIT, -poses[8 * i + 1] * UNIT, poses[8 * i + 2] * UNIT)
  const read = () => (reading ??= solver.readSelectedBodies(slots, { posesOnly: true }).then((next) => {
    const dt = (stepped - readAt) * STEP
    readAt = stepped
    if (dt > 0) {
      fastest = 0
      for (let i = 0; i < bodies.length; i++) {
        for (let c = 0; c < 3; c++) velocities[3 * i + c] = (next[8 * i + c] - poses[8 * i + c]) / dt
        fastest = Math.max(fastest, Math.hypot(velocities[3 * i], velocities[3 * i + 1], velocities[3 * i + 2]) * UNIT)
      }
      const v = new Vector3(next[8 * last] - poses[8 * last], poses[8 * last + 1] - next[8 * last + 1], next[8 * last + 2] - poses[8 * last + 2]).scaleInPlace(UNIT / dt)
      if (crownV) knock = Math.max(knock, v.subtract(crownV).length())
      crownV = v
    }
    poses = next
  }).finally(() => { reading = null }))
  const q = new Quaternion(), p = new Vector3(), a = new Vector3(), b = new Vector3()

  return {
    read,
    advance(steps) {
      if (reading || !steps) return // (the GPU behind: these steps dropped, never queued, so it never lags further)
      solver.editBodies(bodies.map((body, i) => {
        const lost = masses[i] * (drags[i] ** steps - 1)
        return { body, impulse: [velocities[3 * i] * lost, velocities[3 * i + 1] * lost, velocities[3 * i + 2] * lost] as AvbdTuple3 }
      }))
      for (let n = 0; n < steps; n++) solver.step()
      stepped += steps
      void read()
    },
    pose(k, out) {
      // (the world's y flipped: a rotation's x and z turn the other way)
      q.set(-poses[8 * k + 4], poses[8 * k + 5], -poses[8 * k + 6], poses[8 * k + 7])
      Matrix.ComposeToRef(Vector3.OneReadOnly, q, position(k, p), out)
    },
    frond(f, chain, side) {
      side.setAll(0)
      fronds[f].forEach(([i, j], r) => {
        position(i, a); position(j, b)
        a.addToRef(b, chain[r]).scaleInPlace(0.5)
        side.addInPlace(b.subtractInPlace(a))
      })
      side.normalize()
    },
    speed: () => fastest,
    knock() { const k = knock; knock = 0; return k },
    push(x, y, reach, dv) {
      solver.editBodies(bodies.map((body, i) => ({ body, impulse: world(thrust(position(i, p), x, y, reach, dv, a).scaleInPlace(masses[i])) })))
      for (const j of joints) {
        const at = j.at.reduce((sum, i) => sum.addInPlace(position(i, p)), new Vector3()).scaleInPlace(1 / j.at.length)
        if (shake(at, x, y, reach, dv) > j.hold) for (const c of j.constraints.splice(0)) solver.disableConstraint(c.slot)
      }
    },
    dispose() { solver.destroy() },
  }
}
