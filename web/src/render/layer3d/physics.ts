// Rigid bodies for a map's scene script (docs/3D-MAPS.md "Physics"): Havok,
// its wasm loaded once and early (index.ts starts it as a 3D map loads, in
// parallel, so that a first break has no hitch; the service worker keeps it,
// as every built file), then a world per script. The world is in the
// script's frame (the ground image's pixels, x right, y down, z away) as
// Havok likes it: in metres (UNIT pixels each), y up. Its bodies' nodes are
// in a scene of their own that is never drawn: what draws a body takes its
// place in the image's frame (`placed`). A static wall fills all in front of
// the play plane (z < WALL), so that nothing crosses it; the solid a script
// gives as `terrain` patches, built where they are needed. Stepped on the
// game's time, in fixed steps, only when asked (nothing moving: not at all).
// All local to the page: nothing is sent, nothing of the engine's is read.
import HavokPhysics from '@babylonjs/havok'
import wasm from '@babylonjs/havok/lib/esm/HavokPhysics.wasm?url'
import { Scene } from '@babylonjs/core/scene.js'
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js'
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { HavokPlugin } from '@babylonjs/core/Physics/v2/Plugins/havokPlugin.js'
import { PhysicsBody } from '@babylonjs/core/Physics/v2/physicsBody.js'
import { PhysicsShapeBox, PhysicsShapeMesh } from '@babylonjs/core/Physics/v2/physicsShape.js'
import { PhysicsMotionType } from '@babylonjs/core/Physics/v2/IPhysicsEnginePlugin.js'
import type { PhysicsEngine } from '@babylonjs/core/Physics/v2/physicsEngine.js'
import '@babylonjs/core/Physics/joinedPhysicsEngineComponent.js' // (Scene.enablePhysics)

/** Pixels a metre. */
export const UNIT = 100
/** In front of this depth (pixels), the play plane's wall: nothing goes nearer. */
export const WALL = 2
/** The fixed step (s); at most this many a frame. */
const STEP = 1 / 60, STEPS = 6
/** Gravity (pixels/s², down). */
const GRAVITY = 700

let loading: ReturnType<typeof HavokPhysics> | null = null
/** Starts loading Havok (once): early, so it is there when a script asks. */
export function preloadPhysics() {
  loading ??= HavokPhysics({ locateFile: () => wasm })
  return loading
}

/** The image's frame to the world's: y flipped, in metres. */
const FLIP = Matrix.Scaling(1 / UNIT, -1 / UNIT, 1 / UNIT), UNFLIP = Matrix.Scaling(UNIT, -UNIT, UNIT)

export class Physics {
  readonly scene: Scene
  readonly plugin: HavokPlugin
  /** The play plane's wall: a static slab in front of it. */
  readonly wall: PhysicsBody
  private simulated = 0
  private patches: { body: PhysicsBody; mesh: Mesh; x0: number; x1: number }[] = []

  constructor(engine: AbstractEngine, havok: Awaited<ReturnType<typeof HavokPhysics>>, readonly width: number, readonly height: number) {
    this.scene = new Scene(engine, { virtual: true })
    this.plugin = new HavokPlugin(true, havok)
    this.scene.enablePhysics(new Vector3(0, -GRAVITY / UNIT, 0), this.plugin)
    // The wall, and a floor (the image's bottom: nothing falls for ever), wider than the image.
    this.wall = this.box(width / 2, height / 2, WALL - 1000, 3 * width, 3 * height, 2000)
    this.box(width / 2, height + 500, 0, 3 * width, 1000, 4000)
  }

  /** A static box: its centre, its size (image pixels). */
  box(x: number, y: number, z: number, width: number, height: number, depth: number): PhysicsBody {
    const body = new PhysicsBody(new TransformNode('box', this.scene), PhysicsMotionType.STATIC, false, this.scene)
    body.shape = new PhysicsShapeBox(this.world(x, y, z), Quaternion.Identity(), new Vector3(width, height, depth).scale(1 / UNIT), this.scene)
    return body
  }

  /** A point of the image (pixels) in the world (metres); as well a velocity (pixels/s; a spin about z turns its sign). */
  world(x: number, y: number, z: number): Vector3 {
    return new Vector3(x / UNIT, -y / UNIT, z / UNIT)
  }
  /** A point of the world in the image. */
  image(v: Vector3): Vector3 {
    return new Vector3(v.x * UNIT, -v.y * UNIT, v.z * UNIT)
  }

  /** Where a body has taken what it carries: `local` (the thing in the image's frame as it was when the body was made at
   *  `from`, image pixels) moved as the body has, into `out`. */
  placed(node: TransformNode, local: Matrix, from: Vector3, out: Matrix): Matrix {
    // the image → the body's frame at the start (its centre at `from`, unturned) → the world now → the image
    const world = Matrix.Compose(Vector3.One(), node.rotationQuaternion ?? Quaternion.Identity(), node.position)
    return local.multiplyToRef(Matrix.Translation(-from.x, -from.y, -from.z).multiply(FLIP).multiply(world).multiply(UNFLIP), out)
  }

  /**
   * A static patch of the solid, from x0 to x1 (pixels), between depths z0 and z1: its top surface, `top(x, z)` the image's
   * y there (or null: none), sampled every `step` pixels. Patches there before (overlapping it) are made again with it: the
   * ground changed.
   */
  terrain(x0: number, x1: number, z0: number, z1: number, top: (x: number, z: number) => number | null, step = 8) {
    for (const p of this.patches.filter((p) => p.x1 > x0 && p.x0 < x1)) { x0 = Math.min(x0, p.x0); x1 = Math.max(x1, p.x1); this.dropPatch(p) }
    const nx = Math.max(2, Math.ceil((x1 - x0) / step) + 1), nz = Math.max(2, Math.ceil((z1 - z0) / step) + 1)
    const positions: number[] = [], indices: number[] = [], ys: (number | null)[] = []
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const x = Math.min(x1, x0 + i * step), z = Math.min(z1, z0 + j * step), y = top(x, z)
      ys.push(y)
      positions.push(x / UNIT, -(y ?? 0) / UNIT, z / UNIT)
    }
    for (let j = 0; j + 1 < nz; j++) for (let i = 0; i + 1 < nx; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1
      if ([a, b, c, d].some((k) => ys[k] === null)) continue
      indices.push(a, c, b, b, c, d)
    }
    if (!indices.length) return
    const mesh = new Mesh('terrain', this.scene)
    Object.assign(new VertexData(), { positions, indices }).applyToMesh(mesh, false)
    const body = new PhysicsBody(mesh, PhysicsMotionType.STATIC, false, this.scene)
    body.shape = new PhysicsShapeMesh(mesh, this.scene)
    this.patches.push({ body, mesh, x0, x1 })
  }
  private dropPatch(p: Physics['patches'][number]) {
    p.body.shape?.dispose(); p.body.dispose(); p.mesh.dispose()
    this.patches.splice(this.patches.indexOf(p), 1)
  }

  /** Steps the world to the game's time `t` (s), in fixed steps (behind, at most STEPS a frame, longer: slower pages keep up;
   *  over a long gap, the rest dropped); `moving` false: nothing to step (the clock kept up). */
  step(t: number, moving: boolean) {
    if (!moving || t < this.simulated || t - this.simulated > 0.5) this.simulated = moving ? t - STEP : t
    const engine = this.scene.getPhysicsEngine() as PhysicsEngine | null, steps = Math.min(STEPS, Math.floor((t - this.simulated) / STEP))
    const h = Math.min(2 * STEP, (t - this.simulated) / Math.max(1, steps))
    for (let n = 0; n < steps; n++) {
      this.simulated += h
      if (engine) this.plugin.executeStep(h, engine.getBodies())
    }
  }

  dispose() {
    for (const p of [...this.patches]) this.dropPatch(p)
    this.scene.dispose()
  }
}

/** A world for a script, once Havok is there (it is being loaded, early); null if it cannot be. */
export async function createPhysics(engine: AbstractEngine, width: number, height: number): Promise<Physics | null> {
  try {
    return new Physics(engine, await preloadPhysics(), width, height)
  } catch (err) {
    console.warn('[warmux] physics:', err)
    return null
  }
}
