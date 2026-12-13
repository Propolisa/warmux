// Soft and rigid bodies for a map's scene script (docs/3D-MAPS.md
// "Physics"), all local to the page: nothing is sent, nothing of the
// engine's is read, so nothing needs to land alike on every page. Two
// solvers, by the Quality:
//  - high, where WebGPU is (a secure page): AVBD's (avbd-babylon), on the
//    GPU. Its code is fetched, and its shaders compiled, only once the game
//    has played a while, when the page is idle: never as a map loads.
//  - else (medium; high without WebGPU, or till AVBD is there, or if it
//    fails): a tiny verlet of our own (verlet.ts), in JavaScript, nothing
//    to fetch.
// Both are stepped on the game's time, in fixed steps, and only while
// something moves. Frame: the ground image's pixels (x right, y down, z
// away); the play plane's wall (z < WALL) is never crossed.
import type { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import type { Quality } from './script'
import { verlet } from './verlet'

/** Pixels a metre (AVBD's world is in metres, y up). */
export const UNIT = 100
/** In front of this depth (pixels), the play plane's wall: nothing goes nearer. */
export const WALL = 2
/** The fixed step (s); at most STEPS a frame; gravity (pixels/s², down). */
export const STEP = 1 / 60, STEPS = 4, GRAVITY = 700
/** Air drag (a step's velocity kept): a trunk's, a frond's (a leafy sail). */
export const AIR = 0.995, SAIL = 0.96

/** The solid under what falls: its top's y at (x, z), smooth (the image's bottom where none), and how far what falls may
 *  go (pixels): the image's width and height, a depth behind the play plane. */
export type Ground = { width: number; height: number; depth: number; top(x: number, z: number): number }

/** A body built of trunk segments and fronds (a palm's top, as it breaks off: image pixels, as it stood). */
export type Wreck = {
  /** Bottom to top, the last the crown: each its centre, its axis (unit, up the trunk), its length and radius. */
  segments: { at: Vector3; axis: Vector3; length: number; radius: number }[]
  /** Each its midrib (points from its foot on the crown to its tip), the way across it, its width, how hard its foot holds
   *  (0 … 1). */
  fronds: { points: Vector3[]; side: Vector3; width: number; strength: number }[]
  /** Thrown at `v` (pixels/s), turning at `spin` (radians/s, as the view turns) about `com`; how big it is (1: as drawn). */
  v: Vector3; spin: number; com: Vector3; scale: number
  /** Per joint between segments (0 … 1): how hard it holds. */
  strength: number[]
}

/** A wreck as it moves: what draws it reads it after each frame. */
export interface Falling {
  /** `steps` fixed steps further. */
  advance(steps: number): void
  /** Segment `k`'s motion since it broke off (a rotation about its centre then a move, image pixels), into `out`. */
  pose(k: number, out: Matrix): void
  /** Frond `f`'s midrib now, as 4 points (foot to tip, for a cubic), and the way across it, into `chain` and `side`. */
  frond(f: number, chain: Vector3[], side: Vector3): void
  /** Its fastest part's speed (pixels/s), and the crown's sharpest change of velocity since the last call (a knock). */
  speed(): number
  knock(): number
  /** A blast at (x, y) (image pixels) reaching `reach`: its parts thrown away from it, at most at `dv` (pixels/s) (`shake`),
   *  the joints it shakes harder than they hold broken. */
  push(x: number, y: number, reach: number, dv: number): void
  dispose(): void
}

/** How hard a blast at (x, y) reaching `reach`, `dv` at its centre, shakes a point `at` (pixels/s). */
export const shake = (at: Vector3, x: number, y: number, reach: number, dv: number) => dv * Math.max(0, 1 - Math.hypot(at.x - x, at.y - y) / reach)
/** A blast's throw of a point `at` (pixels/s, into `out`): away from it, as hard as it shakes it (zero out of reach). */
export function thrust(at: Vector3, x: number, y: number, reach: number, dv: number, out: Vector3) {
  const v = shake(at, x, y, reach, dv) / (Math.hypot(at.x - x, at.y - y) || 1)
  return out.set((at.x - x) * v, (at.y - y) * v, 0)
}
/** How hard a shake or a landing (pixels/s) a joint of `strength` (0 … 1) takes before it breaks. */
export const holds = (strength: number) => 160 + 300 * strength

/** A solver's way to make wrecks fall. */
export type Solver = { fall(w: Wreck, ground: Ground): Falling }

export type Physics = {
  /** The solver now: AVBD's once it is there, the verlet till then. */
  readonly solver: Solver
  /** Each frame, at game time `t` (s): AVBD fetched and warmed when the time comes. */
  frame(t: number): void
  dispose(): void
}

/** After this much game time (s), at the page's next idle moment, AVBD is fetched and its shaders compiled. */
const WARM_AFTER = 5
/** As much of WebGPU as is asked here (whether the page has an adapter). */
type GPU = { requestAdapter(): Promise<object | null> }

/** The physics of a script at `quality`. */
export function createPhysics(quality: Quality): Physics {
  const cheap = verlet(quality)
  let solver = cheap, gpu: { solver: Solver; dispose(): void } | null = null, alive = true, asked = false
  const webgpu = quality === 'high' && typeof navigator !== 'undefined' && 'gpu' in navigator && globalThis.isSecureContext
  const fail = (err: unknown) => { console.warn('[warmux] AVBD (WebGPU) physics unavailable, verlet kept:', err); solver = cheap }
  return {
    get solver() { return solver },
    frame(t) {
      if (!webgpu || asked || t < WARM_AFTER) return
      asked = true
      const idle = (f: () => void) => ('requestIdleCallback' in globalThis ? requestIdleCallback(f, { timeout: 3000 }) : setTimeout(f, 500))
      idle(() => void (navigator as Navigator & { gpu: GPU }).gpu.requestAdapter().then((adapter) => {
        if (!adapter) throw new Error('no WebGPU adapter')
        return import('./avbd')
      }).then((m) => m.createAvbd()).then((made) => {
        if (!alive) return made.dispose()
        gpu = made
        solver = { fall(w, ground) { try { return made.solver.fall(w, ground) } catch (err) { fail(err); return cheap.fall(w, ground) } } }
      }, fail))
    },
    dispose() { alive = false; gpu?.dispose() },
  }
}
