// Soft and rigid bodies for a map's scene script (docs/3D-MAPS.md
// "Physics"), all local to the page: nothing is sent, nothing of the
// engine's is read, so nothing needs to land alike on every page. A world
// holds the palms that may fall, each whole as it stands: its root on an
// elastic joint to the ground, its trunk's segments on elastic joints, its
// fronds soft. Two solvers, by the Quality:
//  - high, where WebGPU is (a secure page): AVBD's (avbd-babylon), on the
//    GPU: fetched, and its world built (every palm, the ground), as the map
//    loads, so a fall costs nothing then.
//  - else (medium; high without WebGPU, or if AVBD fails): a tiny verlet of
//    our own (verlet.ts), in JavaScript, nothing to fetch; a palm's bodies
//    made as it breaks (cheap).
// Stepped on the game's time, in fixed steps, only while something moves.
// Frame: the ground image's pixels (x right, y down, z away); the play
// plane's wall (z < WALL) is never crossed.
import type { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import type { Quality } from './script'
import { verlet } from './verlet'

/** Pixels a metre (AVBD's world is in metres, y up). */
export const UNIT = 100
/** In front of this depth (pixels), the play plane's wall: nothing goes nearer. */
export const WALL = 2
/** The fixed step (s); at most STEPS a frame (behind further: slower, never lagging); gravity (pixels/s², down). */
export const STEP = 1 / 60, STEPS = 4, GRAVITY = 700
/** Air drag (a step's velocity kept): a trunk's, a frond's (a leafy sail). */
export const AIR = 0.995, SAIL = 0.96

/** The solid under what falls: whether a point is in it (dug holes out), its top's y at (x, z), smooth (the image's bottom
 *  where none), and how far what falls may go (pixels): the image's width and height, a depth behind the play plane. */
export type Ground = { width: number; height: number; depth: number; solid(x: number, y: number, z: number): boolean; top(x: number, z: number): number }

/** A palm, whole, as it stands (image pixels). */
export type Wreck = {
  /** Root to top, the last the crown: each its centre, its axis (unit, up the trunk), its length and radius. */
  segments: { at: Vector3; axis: Vector3; length: number; radius: number }[]
  /** Each its midrib (points from its foot on the crown to its tip), the way across it, its width, how hard its foot holds
   *  (0 … 1). */
  fronds: { points: Vector3[]; side: Vector3; width: number; strength: number }[]
  /** How big it is (1: as drawn); per joint between segments (0 … 1), how hard it holds. */
  scale: number; strength: number[]
}

/** How a palm breaks: at joint `cut` (between segments cut and cut + 1; −1: torn from its root; WHOLE: nowhere, it is only
 *  shaken), what is above thrown at `v` (pixels/s) turning at `spin` (radians/s, as the view turns) about `com`; what is
 *  below stays, swaying on its root. */
export type Break = { cut: number; v: Vector3; spin: number; com: Vector3 }
export const WHOLE = Infinity

/** A broken palm as it moves: what draws it reads it after each frame. */
export interface Falling {
  /** Segment `k`'s motion since it broke (a rotation about its centre then a move, image pixels), into `out`. */
  pose(k: number, out: Matrix): void
  /** Frond `f`'s midrib now, as 4 points (foot to tip, for a cubic), and the way across it, into `chain` and `side`. */
  frond(f: number, chain: Vector3[], side: Vector3): void
  /** Its fastest part's speed (pixels/s), and the crown's sharpest change of velocity since the last call (a knock). */
  speed(): number
  knock(): number
  /** A blast at (x, y) (image pixels) reaching `reach`: its parts thrown away from it, at most at `dv` (pixels/s) (`shake`),
   *  the joints it shakes harder than they hold broken. */
  push(x: number, y: number, reach: number, dv: number): void
}

/** The palms of a world and the ground they stand on. */
export interface World {
  /** Palm `i` breaks (it is as `wreck` says now). */
  fall(i: number, wreck: Wreck, how: Break): Falling
  /** `dt` seconds further (game time), in fixed steps: call it while something moves. */
  advance(dt: number): void
  /** A hole dug (image pixels): the ground there gone. */
  dig(x: number, y: number, radius: number): void
  dispose(): void
}

/** How hard a blast at (x, y) reaching `reach`, `dv` at its centre, shakes a point `at` (pixels/s). */
export const shake = (at: Vector3, x: number, y: number, reach: number, dv: number) => dv * Math.max(0, 1 - Math.hypot(at.x - x, at.y - y) / reach)
/** A blast's throw of a point `at` (pixels/s, into `out`): away from it, as hard as it shakes it (zero out of reach). */
export function thrust(at: Vector3, x: number, y: number, reach: number, dv: number, out: Vector3) {
  const v = shake(at, x, y, reach, dv) / (Math.hypot(at.x - x, at.y - y) || 1)
  return out.set((at.x - x) * v, (at.y - y) * v, 0)
}
/** How hard a shake or a landing (pixels/s) a joint of `strength` (0 … 1) takes before it breaks: a frond's foot, a trunk's. */
export const holds = (strength: number) => 160 + 300 * strength
export const trunkHolds = (strength: number) => 2 * holds(strength)
/** The fewest segments a piece of trunk has: a palm breaks into long pieces, never into every segment. */
export const PIECE = 3
/** The joints a blast breaks (`shaken`: how hard it shakes each; a trunk's has its `joint`, a frond foot's none): each it
 *  shakes past its hold, the hardest first, but no trunk joint nearer than PIECE to a break (`cuts`: the trunk's, −1 at its
 *  root; those it makes added). */
export function blasted<J extends { hold: number; joint?: number }>(joints: J[], shaken: (j: J) => number, cuts: number[]): J[] {
  const past = joints.map((j) => ({ j, by: shaken(j) })).filter(({ j, by }) => by > j.hold).sort((a, b) => b.by - a.by)
  const broken: J[] = []
  for (const { j } of past) {
    if (j.joint !== undefined && cuts.some((c) => Math.abs(c - j.joint!) < PIECE)) continue
    if (j.joint !== undefined) cuts.push(j.joint)
    broken.push(j)
  }
  return broken
}

export type Physics = {
  /** A world of `palms` (as they stand) on `ground`, made as the map loads (the map's loading waits for it). */
  world(palms: Wreck[], ground: Ground): Promise<World>
  dispose(): void
}

/** As much of WebGPU as is asked here (whether the page has an adapter). */
type GPU = { requestAdapter(): Promise<object | null> }

/** The physics of a script at `quality`: AVBD's, fetched now, where it can run; else, or if it fails, the verlet. */
export function createPhysics(quality: Quality): Physics {
  const webgpu = quality === 'high' && typeof navigator !== 'undefined' && 'gpu' in navigator && globalThis.isSecureContext
  const fail = (err: unknown) => { console.warn('[warmux] AVBD (WebGPU) physics unavailable, verlet used:', err); return null }
  const avbd = webgpu
    ? (navigator as Navigator & { gpu: GPU }).gpu.requestAdapter().then((adapter) => {
      if (!adapter) throw new Error('no WebGPU adapter')
      return import('./avbd')
    }).then((m) => m.createAvbd()).catch(fail)
    : Promise.resolve(null)
  return {
    async world(palms, ground) {
      const gpu = await avbd
      try { if (gpu) return gpu.world(palms, ground) } catch (err) { fail(err) }
      return verlet(quality, palms, ground)
    },
    dispose() { void avbd.then((gpu) => gpu?.dispose()) },
  }
}
