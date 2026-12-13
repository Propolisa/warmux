// A map's scene script (docs/3D-MAPS.md): Babylon content of the map's own,
// made by a committed module the map names (`<scene>name</scene>` in its
// config.xml: web/maps/<name>/scene.js, listed in web/maps/index.ts), around
// a node named "levelPlane" whose frame is the play plane's (the ground
// image's pixels: x right, y down, z away). The renderer places the script's
// content so that node lies on the play plane exactly, behind the ground's
// parts' depth rules: drawn with them, behind the plane, never over a sprite.
// What the script puts in front of the plane (`front`) is drawn with them
// too, and again over the sprites, faint (x-ray): it never hides them; or,
// relief in the plane's own look, with them only (the sprites over it, as
// over the plane).
//
// The script hears the game through data every peer has alike (the ground's
// digs, the engine's turn and HUD events, the game's time), and draws from
// seeded randomness only: every page shows the same, nothing is sent, the
// engine's state is never touched. Its errors are caught and logged: the
// script is dropped, the game goes on.
import type { Scene } from '@babylonjs/core/scene.js'
import type { Node } from '@babylonjs/core/node.js'
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js'
import type { Material } from '@babylonjs/core/Materials/material.js'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { hash01 } from './generators'
import type { Surface, Rect } from './flora'
import type { DigField } from './digs'
import { createPhysics, type Physics } from './physics'

/** What a scene script's module exports. */
/** What a scene script's module exports: its createScene may return a promise, which the map's loading waits for (its
 *  physics world ready, say). */
export type SceneModule = { createScene(ctx: SceneContext): void | Promise<void> }

/** The game's events, as a script hears them; `replay`: it happened before the script was made (its state at once, no motion). */
export type SceneEvents = {
  /** The script is made and its past events replayed. */
  start: []
  /** A circle dug in the ground (image pixels). */
  dig: [{ x: number; y: number; radius: number; replay: boolean }]
  /** An explosion (one that dug: `strength`, its radius in pixels). */
  explosion: [{ x: number; y: number; radius: number; strength: number; replay: boolean }]
  /** An image merged into the ground (a tree, a chest: the engine's to stand on), image pixels. */
  merged: [{ x: number; y: number; width: number; height: number }]
  /** A new turn (the engine's turn event, as parsed). */
  turn: [unknown]
  /** The wind changed (−100 … 100). */
  wind: [number]
  /** The water rose: its top as drawn (its waves' highest, image pixels). */
  water: [number]
  /** Each frame drawn: the game's time and the time since the last frame (seconds). */
  frame: [number, number]
}

export type SceneContext = {
  scene: Scene
  /** The map: its name, its ground's size (image pixels), its seed (the same on every page), its files. */
  map: {
    name: string; width: number; height: number; seed: number
    readFile(file: string): Uint8Array
    /** The images the map merges into its ground (config.xml's elements), decoded (RGBA): their colours, for the script's. */
    elements: Picture[]
    /** The generated solid's surface (flora.ts Surface), if the map has one. */
    surface: Surface | null
    /** The holes dug so far: at (x, y), how far outside the nearest (< 0: dug). */
    digs: Pick<DigField, 'at'>
    /** A new material as the play plane's solid looks (its pattern, its band at insets `uv2.x` under its width, light by the
     *  normals), its holes cut through it as through the plane: for relief of the script's in front of it; `top`: all of it
     *  one colour, the pattern's base colour times `top` (rgb: a shade of the relief's own; cheap, no pattern), or with
     *  `pattern` its pattern and band as the plane's, their colours times `top` (a shade of its own, shaded). Null if none. */
    skin(top?: [number, number, number], options?: { pattern?: boolean }): Material | null
  }
  /** The Quality ('medium' or 'high'; at Low, software, no script runs): thin what is drawn on 'medium'. */
  quality: 'medium' | 'high'
  /** A random stream from the map's seed and `keys` (never Math.random: the same on every page). */
  rng(...keys: (string | number)[]): () => number
  /** The game's time (seconds), as drawn: not the wall clock. */
  readonly time: number
  /** Puts the script's meshes in front of the play plane (z < 0), an exception the map's look asks for (below the skyline):
   *  drawn with the ground, then again over the objects, faint, so that no sprite is hidden; `xray` false: with the ground
   *  only, the objects over them (relief in the plane's look, `map.skin`: what it covers shows over it as over the plane). */
  front(meshes: AbstractMesh[], options?: { xray?: boolean }): void
  /** Rigid bodies (physics.ts): the script's world, Havok's, made on the first call (its wasm loaded as the map was, so
   *  soon there), its play plane's wall in it; null if Havok cannot run. Disposed with the script. */
  physics(): Promise<Physics | null>
  /** Hears an event. */
  on<E extends keyof SceneEvents>(event: E, handler: (...args: SceneEvents[E]) => void): void
}

export type Picture = { file: string; width: number; height: number; data: Uint8ClampedArray }

/** The name of the node that is the play plane in a script's scene. */
export const LEVEL_PLANE = 'levelPlane'

export type SceneScript = {
  /** The game's events (image pixels). */
  dig(x: number, y: number, radius: number): void
  merged(rect: Rect): void
  water(y: number): void
  engineEvent(type: string, json: string | undefined): void
  /** Each frame: placed by the ground's matrix (image pixels → world), at game time `time` (seconds). */
  frame(ground: Matrix, time: number): void
  dispose(): void
  /** Settled once what its createScene waits for is (the map's loading waits for it). */
  ready: Promise<void>
}

/** A stream of numbers in [0, 1) (mulberry32) from a seed and keys. */
export function stream(seed: number, keys: (string | number)[]): () => number {
  let s = seed | 0
  for (const k of keys) for (const c of String(k)) s = Math.floor(hash01(s * 31 + c.charCodeAt(0)) * 4294967296) | 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Runs a script: its module's createScene, then the events so far
 * (`past`), then each as it comes; its meshes added to `meshes.behind`
 * (drawn behind the play plane), or `meshes.xray` (in front of it, x-rayed).
 * Null if it failed (logged).
 */
export function runScript(scene: Scene, module: SceneModule, map: SceneContext['map'], quality: SceneContext['quality'],
  past: { digs: [number, number, number][]; rects: Rect[]; water: number }, meshes: { behind: AbstractMesh[]; xray: AbstractMesh[] }): SceneScript | null {
  const handlers = new Map<string, ((...args: never[]) => void)[]>()
  const root = new TransformNode('scene script', scene)
  let time = 0, alive = true, plane: Matrix | null = null, world: Promise<Physics | null> | null = null
  const own: AbstractMesh[] = [], forward = new Set<AbstractMesh>(), xrayed = new Set<AbstractMesh>() // (its meshes; those put in front, x-rayed)
  // What the script makes (in createScene, or as it hears an event: the nodes new since, by id): under the root (placed
  // with the plane), its meshes drawn.
  const making = (run: () => void) => {
    const since = scene.getUniqueId()
    try { run() } finally {
      const added = <T extends Node>(list: T[]) => { const out: T[] = []; for (let k = list.length - 1; k >= 0 && list[k].uniqueId > since; k--) out.push(list[k]); return out }
      for (const node of [...added(scene.transformNodes), ...added(scene.meshes)]) if (!node.parent) node.parent = root
      for (const m of added(scene.meshes)) { Object.assign(m, { isPickable: false, alwaysSelectAsActiveMesh: true }); own.push(m); (xrayed.has(m) ? meshes.xray : meshes.behind).push(m) }
    }
  }
  const fail = (err: unknown) => {
    console.warn("[warmux] the map's scene script failed, dropped:", err)
    script.dispose()
  }
  const emit = <E extends keyof SceneEvents>(event: E, ...args: SceneEvents[E]) => {
    if (!alive) return
    try { making(() => { for (const h of handlers.get(event) ?? []) (h as (...a: SceneEvents[E]) => void)(...args) }) } catch (err) { fail(err) }
  }
  const ctx: SceneContext = {
    scene, map, quality,
    rng: (...keys) => stream(map.seed, keys),
    get time() { return time },
    front(list, { xray = true } = {}) {
      for (const m of list) {
        forward.add(m)
        if (!xray) continue
        xrayed.add(m)
        const k = meshes.behind.indexOf(m)
        if (k >= 0 && own.includes(m)) { meshes.behind.splice(k, 1); meshes.xray.push(m) }
      }
    },
    physics: () => (world ??= createPhysics(scene.getEngine(), map.width, map.height).then((w) => (alive ? w : (w?.dispose(), null)))),
    on(event, handler) { (handlers.get(event) ?? handlers.set(event, []).get(event)!).push(handler as never) },
  }
  const dig = (x: number, y: number, radius: number, replay: boolean) => {
    emit('dig', { x, y, radius, replay })
    emit('explosion', { x, y, radius, strength: radius, replay })
  }
  const script: SceneScript = {
    ready: Promise.resolve(),
    dig: (x, y, radius) => dig(x, y, radius, false),
    merged: ([x, y, width, height]) => emit('merged', { x, y, width, height }),
    water: (y) => emit('water', y),
    engineEvent(type, json) {
      if (type !== 'turn' && type !== 'hud') return
      try {
        const data = json ? JSON.parse(json) : null
        if (type === 'turn') emit('turn', data)
        else if (data && typeof data.wind === 'number' && data.wind !== wind) emit('wind', (wind = data.wind))
      } catch { /* (not JSON: not for us) */ }
    },
    frame(ground, t) {
      if (!alive || !plane) return
      // The plane's frame in the script's scene, onto the play plane's.
      root.freezeWorldMatrix(plane.multiply(ground))
      for (const m of own) m.computeWorldMatrix(true)
      const dt = time ? Math.max(0, t - time) : 0
      time = t
      emit('frame', t, dt)
    },
    dispose() {
      if (!alive) return
      alive = false
      root.dispose(false, true)
      void world?.then((w) => w?.dispose())
      for (const list of [meshes.behind, meshes.xray]) for (const m of own) { const k = list.indexOf(m); if (k >= 0) list.splice(k, 1) }
      own.length = 0
    },
  }
  let wind = NaN, made: unknown
  try {
    making(() => { made = module.createScene(ctx) })
    const node = scene.getTransformNodeByName(LEVEL_PLANE) ?? scene.getMeshByName(LEVEL_PLANE)
    if (!node) throw new Error('no node named ' + LEVEL_PLANE)
    root.freezeWorldMatrix(Matrix.Identity())
    plane = node.computeWorldMatrix(true).clone().invert()
    if (import.meta.env?.DEV) inFront(own.filter((m) => !forward.has(m)), plane)
  } catch (err) {
    fail(err)
    return null
  }
  if (!alive) return null
  script.ready = Promise.resolve(made).then(() => {}, (err) => console.warn('[warmux] scene script:', err))
  emit('start')
  for (const r of past.rects) script.merged(r)
  for (const [x, y, r] of past.digs) dig(x, y, r, true)
  if (past.water < Infinity) script.water(past.water)
  return alive ? script : null
}

/** In development: a warning for each mesh reaching in front of the play plane (z < 0 in its frame), by its bounds, not put there (`front`). */
function inFront(meshes: AbstractMesh[], toPlane: Matrix) {
  for (const m of meshes) {
    const box = m.getBoundingInfo().boundingBox
    const z = Math.min(...box.vectorsWorld.map((v) => Vector3.TransformCoordinates(v, toPlane).z))
    if (z < -0.5) console.warn(`[warmux] scene script: "${m.name}" reaches ${(-z).toFixed(1)} px in front of the play plane (ctx.front puts it there)`)
  }
}

/** Images (files' bytes) decoded to RGBA, for a script's map info; those the browser cannot read left out. */
export async function pictures(files: { file: string; bytes: Uint8Array }[]): Promise<Picture[]> {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') return []
  const out: Picture[] = []
  for (const { file, bytes } of files) {
    try {
      const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]))
      const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
      g.drawImage(bitmap, 0, 0)
      out.push({ file, width: bitmap.width, height: bitmap.height, data: g.getImageData(0, 0, bitmap.width, bitmap.height).data })
    } catch { /* (not an image) */ }
  }
  return out
}
