// The world as a 2.5D scene: the layers the engine records its frame in
// (engine/src/web/scene.h SceneLayer), each at a real depth z, from -1 (the
// farthest sky) to 1 (in front), its records in its own pixels, mapped to the
// view by the layer's transform. Seen as by an orthographic camera (each
// layer's plane, babylon.ts EYE): what is opaque is drawn first, front to
// back, writing depth; the rest back to front over it, testing it. In a layer, the engine's order is kept as depth
// steps (`STEPS` per layer, each a little nearer), so either way a draw covers
// those before it. Effects plug into a layer by its name (`Look`); the
// interface stays on the screen, out of the scene. No graphics API here.

export const LAYER_WIND = 64, LAYER_GROUND = 65, LAYER_OBJECTS = 66, LAYER_LABELS = 67, LAYER_WATER = 68, LAYER_INTERFACE = 69
const NAMES = ['wind', 'ground', 'objects', 'labels', 'water', 'interface']
/** Depth steps of a layer's draws, over `BAND` of z: the engine's layers are at least that far apart. */
export const STEPS = 1024, BAND = 0.002

export type Layer = {
  /** The engine's id, and a stable name: 'sky 0' (the farthest) …, 'wind', 'ground', 'objects', 'labels', 'water', 'interface'. */
  id: number; name: string
  z: number
  /** Its pixels to view pixels: a b c d tx ty (x' = a x + c y + tx, y' = b x + d y + ty). */
  m: number[]
  /** On the screen, out of the 2.5D scene (no depth, no effects). */
  screen: boolean
  /** Text (names, energy, timers): effects that light or shade leave it as it is. */
  text: boolean
  /** In front of the ground (objects, labels, water): over the ground's 3D parts too (babylon.ts). */
  front: boolean
}

export const IDENTITY = [1, 0, 0, 1, 0, 0]

export function layer(id: number, z: number, m: ArrayLike<number> = IDENTITY): Layer {
  return { id, name: id < LAYER_WIND ? `sky ${id}` : NAMES[id - LAYER_WIND] ?? `layer ${id}`, z, m: Array.from(m),
    screen: id === LAYER_INTERFACE, text: id === LAYER_LABELS, front: z > 0 }
}

/** What precedes the first LAYER record (the engine records none): the view, in front. */
export const SCREEN = layer(LAYER_INTERFACE, 1)

/** A LAYER record's layer (engine/src/web/scene.cpp: id, then z and the transform as floats). */
export function readLayer(i: Int32Array, f: Float32Array, at: number): Layer {
  return layer(i[at + 1], f[at + 2], f.subarray(at + 3, at + 9))
}

/** The depth of draw `step` of a layer at z: 0 in front to 1 at the back (the depth buffer's range). */
export function depth(z: number, step: number): number {
  return Math.min(1, Math.max(0, (1 - (z + Math.min(step, STEPS - 1) * BAND / STEPS)) / 2))
}

/** a ∘ b: transform b, then a (both a b c d tx ty). */
export function compose(a: ArrayLike<number>, b: ArrayLike<number>): number[] {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
}

/**
 * How a layer is shaded, the effects' slot: its colour times `tint` (r, g, b,
 * a), then mixed toward `fog` (r, g, b) by fog's a. Plain: no change.
 */
export type Look = { tint: [number, number, number, number]; fog: [number, number, number, number] }
export const PLAIN: Look = { tint: [1, 1, 1, 1], fog: [0, 0, 0, 0] }

/** An effect: a layer's look (null: unchanged). Not applied to text or to the screen. */
export type Effect = (layer: Layer) => Look | null

/** Debugging views of the scene (?debug=<name>), off otherwise. */
export const EFFECTS: Record<string, Effect> = {
  // Each layer tinted by its depth: red at the back, through green, to blue in front.
  depth: ({ z }) => {
    const t = (z + 1) / 2
    return { tint: [Math.max(0, 1 - 2 * t) + 0.3, 1 - Math.abs(1 - 2 * t) + 0.3, Math.max(0, 2 * t - 1) + 0.3, 1], fog: [0, 0, 0, 0] }
  },
  // Haze: the farther, the more the colour goes to the sky's blue.
  fog: ({ z }) => ({ tint: [1, 1, 1, 1], fog: [0.62, 0.72, 0.85, Math.max(0, -z) * 0.7] }),
}

export function look(layer: Layer, effect: Effect | null): Look {
  return (effect && !layer.screen && !layer.text && effect(layer)) || PLAIN
}

/** A draw of a frame: its layer, its place in the engine's order, whether it hides what is behind it. */
export type Draw = { layer: Layer; step: number; opaque: boolean }

/**
 * The order to issue a frame's draws in: the scene's opaque ones front to back
 * (they write depth, hiding what they cover from those drawn later), the rest
 * back to front, the engine's order where depths are equal; the screen's last, as recorded.
 */
export function order<T extends Draw>(draws: readonly T[]): T[] {
  const index = new Map(draws.map((d, k) => [d, k]))
  const key = (d: T) => d.layer.z + Math.min(d.step, STEPS - 1) * BAND / STEPS
  const scene = draws.filter((d) => !d.layer.screen)
  const opaque = scene.filter((d) => d.opaque).sort((a, b) => key(b) - key(a) || index.get(b)! - index.get(a)!)
  const blended = scene.filter((d) => !d.opaque).sort((a, b) => key(a) - key(b) || index.get(a)! - index.get(b)!)
  return [...opaque, ...blended, ...draws.filter((d) => d.layer.screen)]
}
