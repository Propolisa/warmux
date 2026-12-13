// The 3D versions of the random map generators (engine/src/map/random_map.cpp):
// each lifts its 2D generator's shapes (their mask, as the engine drew them
// from the map's seed) into a solid whose slice at the play plane is exactly
// that mask, so collisions, the engine and every peer stay as they were; the
// look is the 2D one's: its border colour as wide a band, its texture's
// pattern (the map's part says which, contract.ts) drawn in 3D (material.ts). The model is a glb, like any.
import type { Mask } from './contour'
import type { Generator, Look } from './contract'
import { writeGlb } from './glb'
import { pillow, profileField, type PillowOptions } from './pillow'
import type { Profile } from './material'

export type GeneratorInput = {
  mask: Mask
  look: Look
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

/** The model's glb: its material's extras give the band and the profile (material.ts shades from), seeded by the mask (the map's draw). */
export function generate(name: Generator, { mask, look, depth }: GeneratorInput): Uint8Array {
  const shape = SHAPES[name](depth)
  const mesh = pillow(mask, { ...shape, band: look.borderSize })
  const profile: Profile = { halfDepth: shape.halfDepth, round: shape.round ?? shape.halfDepth, seed: seedOf(mask) }
  return writeGlb(mesh, null, { band: { color: look.border, width: look.borderSize }, profile })
}

/** A seed from a mask, for its pattern: the same for the same draw, on every peer. */
export function seedOf(mask: Mask): number {
  let h = mask.width * 31 + mask.height
  for (let i = 0; i < mask.data.length; i += 97) h = Math.imul(h ^ (mask.data[i] + i), 0x01000193)
  return Math.floor(hash01(h) * 1000)
}

/** What a generated part needs made: its glb and its profile field (material.ts), made off the main thread (worker.ts). */
export type Job = Omit<GeneratorInput, 'mask'> & { generator: Generator; shapes: Uint8Array }
export type Made = { glb: Uint8Array; field: ReturnType<typeof profileField> }
export function make({ generator, shapes: file, ...input }: Job): Made {
  const mask = { ...shapes(file, input.look.alphaThreshold), closed: input.look.closed }
  return { glb: generate(generator, { ...input, mask }), field: profileField(mask) }
}

/** The engine's shapes file (u32 width, height, then alpha bytes) as a mask: alpha at least the map's threshold. */
export function shapes(file: Uint8Array, threshold: number): Mask {
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const width = dv.getUint32(0, true), height = dv.getUint32(4, true), data = new Uint8Array(width * height)
  for (let i = 0; i < data.length; i++) data[i] = file[8 + i] >= threshold ? 1 : 0
  return { width, height, data }
}

