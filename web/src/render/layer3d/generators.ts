// The 3D versions of the random map generators (engine/src/map/random_map.cpp):
// each lifts its 2D generator's shapes (their mask, as the engine drew them
// from the map's seed) into a solid whose slice at the play plane is exactly
// that mask, so collisions, the engine and every peer stay as they were; the
// look is the 2D one's: its texture tiled from the ground's origin, projected
// along z, its border colour as wide a band. The model is a glb, like any.
import type { Mask } from './contour'
import type { Generator, Look } from './contract'
import { writeGlb } from './glb'
import { pillow, type PillowOptions } from './pillow'

export type GeneratorInput = {
  mask: Mask
  look: Look
  /** The look's texture, PNG bytes (null: plain). */
  texture: Uint8Array | null
  /** Thickness at most, pixels. */
  depth: number
}

/** A number in [0, 1) from an integer, the same everywhere (a 32-bit integer hash). */
export function hash01(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const SHAPES: Record<Generator, (depth: number) => Omit<PillowOptions, 'band' | 'texture'>> = {
  // One island: as thick as it may be, its shores sloping wide.
  island: (depth) => ({ halfDepth: depth / 2, round: 0.75 * depth }),
  // Platforms: pillows, each as thick as its own draw makes it (half to all of the depth).
  amoebas: (depth) => ({ halfDepth: depth / 2, depthOf: (key) => 0.5 + 0.5 * hash01(key) }),
}

/** The model's glb. */
export function generate(name: Generator, { mask, look, texture, depth }: GeneratorInput): Uint8Array {
  const mesh = pillow(mask, { ...SHAPES[name](depth), band: look.borderSize, texture: texture ? pngSize(texture) : [64, 64] })
  return writeGlb(mesh, texture, { band: { color: look.border, width: look.borderSize } })
}

/** A PNG's width and height (its IHDR). */
export function pngSize(png: Uint8Array): [number, number] {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return [dv.getUint32(16), dv.getUint32(20)]
}
