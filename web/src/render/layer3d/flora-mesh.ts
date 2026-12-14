// The plants of flora.ts in the Babylon scene: one mesh per kind and variant,
// drawn as thin instances (a palm's base and its top apart, so a blast can
// break it), behind the play plane with the ground's parts, or in front of it
// on a ledge (skirt.ts: grass and bushes, low). Their look is the
// 2D art's: flat fills sampled from the map's own palm (palette), the same
// toon light bands and rim as the relief's (material.ts's constants), and an
// outline about a pixel and a half wide at the ribbons' edges, the trunk's
// silhouette and each cup's lip. All local to the page: nothing is sent,
// nothing of the engine's state is read but the holes dug.
//  - Wind: a sway in the vertex shader, per instance in phase.
//  - A blast near (dig): palms shake and their fronds whip away from it,
//    grass ripples outward (a per-instance impulse: way, strength, start,
//    damped in the vertex shader). Nearer, grass is flattened and a palm
//    snaps at its break: its top falls apart in the script's physics
//    (flora-fall.ts; with too many falling already, it shrinks away). Dug
//    from under them, plants shrink away.
//  - Scorch: a blast near chars them where it reached, the more the nearer
//    (its centre per instance, in the instance's own frame: the shader
//    measures each vertex's way to it), with an ember rim smouldering a
//    while; a palm's falling top keeps its own (flora-fall.ts). The nearest
//    blast's, for the match. Where it hit nearest, fire a moment, then
//    smoke (flora-fire.ts).
// Nothing behind comes nearer than the plane.
import type { Scene } from '@babylonjs/core/scene.js'
import { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { Color3 } from '@babylonjs/core/Maths/math.color.js'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js'
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js'
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js'
import type { Material } from '@babylonjs/core/Materials/material.js'
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer.js'
import '@babylonjs/core/Meshes/thinInstanceMesh.js'
import { CONSTANTS, toGlsl, toWgsl } from './material'
import SOURCE from './flora.glsl?raw'
import { hash01 } from './generators'
import { SCALE, type DigField } from './digs'
import { placeFront, type Skirt } from './skirt'
import { CHAIN, createWrecks } from './flora-fall'
import { createFlames } from './flora-fire'
import { WHOLE, type Physics } from './physics'
import { bush, rock, PALETTE, PALM, palette, palm, placeFlora, reach, tallness, tuft, VARIANTS, spine, type Flora, type Geometry, type Palette, type Plant, type Rect, type Surface } from './flora'

export type FloraLayer = {
  readonly meshes: Mesh[]
  /** In front of the plane (a skirt's): the soft shadows its plants cast on it, drawn with the ground only. */
  readonly shadows: Mesh | null
  /** A circle dug (image pixels): what it takes goes, what is near is shaken, flattened or broken (`animate` false: at once, as
   *  for the digs made before the plants were, sent again). */
  dig(x: number, y: number, radius: number, animate: boolean): void
  /** An image merged into the ground (image pixels): no palm through it. */
  avoid(rect: Rect): void
  /** The wind (the game's, −100 … 100). */
  wind(strength: number): void
  /** The water's top (image pixels; it only rises): what it reaches goes. */
  water(y: number): void
  /** The script's physics: palms fall apart in it (till then, their tops shrink away); settled once its world is made. */
  usePhysics(physics: Physics): Promise<void>
  /** Each frame, at game time `t` (seconds): the wind, the falling tops. */
  update(t: number): void
  dispose(): void
}

/** Breaking: within this of a blast's edge a palm snaps (pixels); shaken out to SHAKE radii plus SHAKE_PX. */
const SNAP = 26, FLATTEN = 28, SHAKE = 4, SHAKE_PX = 140
/** The wind's sway eased out while palms move in the physics (which has no wind), back in once they rest: so fast (1/s). */
const CALM = 2
/** A blast scorches this far beyond its edge (pixels). */
const SCORCH = 70
/** A plant this near a blast's edge catches fire a moment (pixels). */
const FIRE = 30
/** A plant this near the water's top goes (pixels: its waves rise and fall about so much). */
const WET = 12
/** A contact shadow's place: this much before the skirt (pixels). */
const SHADE_Z = -0.5
/** The shadows' buffer, as a kind marked dirty. */
const shadowKind = 'shadows' as const

type Kind = {
  mesh: Mesh; plants: Plant[]
  matrices: Float32Array; kicks: Float32Array; inst: Float32Array; burns: Float32Array
  /** Each plant's own transform, the static one (flattened, tilted). */
  shape: { flat: number; tilt: number; gone: boolean; scorch: Scorch | null }[]
}
/** A blast's scorch: its centre, its reach (image pixels), when (game time, s; −1e4: long ago, its embers out). */
export type Scorch = { x: number; y: number; reach: number; t: number }

/** The plants of a solid (`surface`), seeded, as dense as `density` (0 … 1), in `colors`; `digs`: the holes dug in it; on
 *  `skirt`, its ledge's (in front of the plane), else its back's. */
export function createFlora(scene: Scene, surface: Surface, flora: Flora, seed: number, density: number, colors: Palette,
  digs: Pick<DigField, 'at'>, skirt: Skirt | null = null): FloraLayer {
  const material = new StandardMaterial('flora', scene)
  Object.assign(material, { backFaceCulling: false, disableLighting: true })
  const plugin = new FloraPlugin(material, colors)
  const palmParts = palm(seed), tufts = Array.from({ length: VARIANTS.grass }, (_, k) => tuft(seed + 101 * k))
  const bushParts = Array.from({ length: VARIANTS.bush }, (_, k) => bush(seed + 53 * k)), rocks = rock(seed)
  const size = (...gs: Geometry[]): [number, number] => [tallness(...gs), reach(...gs)]
  const placed = skirt && flora.front
    ? placeFront(skirt, flora.front, seed, density, { grass: size(...tufts), bush: size(...bushParts), rock: size(rocks) }, VARIANTS)
    : placeFlora(surface, flora, seed, density, { palm: reach(palmParts.base, palmParts.top), grass: reach(...tufts) }, PALM.height)
  let clock = 0 // (game time, seconds)
  const now = () => clock

  /** `g` drawn as `n` thin instances (none: the mesh not drawn, else it would be), each its matrix, its [phase, squash,
   *  scorched when, 0], its blast's impulse and its scorch (flora.glsl's floraBurn); written by whoever made it, before it is
   *  drawn or then marked updated.
   *  `chained`: in the chains' material, each instance's chain too (CHAIN's buffers), its matrix the identity. */
  let chains: StandardMaterial | null = null
  const instanced = (name: string, g: Geometry, n: number, inst = new Float32Array(4 * Math.max(1, n)), chained = false) => {
    const mesh = new Mesh(`flora ${name}`, scene)
    const data = Object.assign(new VertexData(), { positions: g.positions, normals: g.normals, indices: g.indices })
    data.applyToMesh(mesh, false)
    mesh.setVerticesData('floraLook', g.looks, false, 4)
    if (chained && !chains) {
      chains = Object.assign(new StandardMaterial('flora chains', scene), { backFaceCulling: false, disableLighting: true })
      new FloraPlugin(chains, colors, true)
    }
    Object.assign(mesh, { material: chained ? chains : material, isPickable: false, alwaysSelectAsActiveMesh: true })
    const matrices = new Float32Array(16 * Math.max(1, n)), kicks = new Float32Array(4 * Math.max(1, n)).fill(-1e4)
    if (chained) for (let i = 0; i < n; i++) Matrix.IdentityReadOnly.copyToArray(matrices, 16 * i)
    mesh.thinInstanceSetBuffer('matrix', matrices, 16, false)
    const burns = new Float32Array(4 * Math.max(1, n))
    mesh.thinInstanceSetBuffer('floraInst', inst, 4, false)
    mesh.thinInstanceSetBuffer('floraKick', kicks, 4, false)
    mesh.thinInstanceSetBuffer('floraBurn', burns, 4, false)
    const chain = chained ? CHAIN.map((a) => { const b = new Float32Array(4 * Math.max(1, n)); mesh.thinInstanceSetBuffer(a, b, 4, false); return b }) : []
    mesh.setEnabled(n > 0)
    return { mesh, matrices, kicks, inst, burns, chain }
  }
  const kind = (name: string, g: Geometry, plants: Plant[]): Kind => {
    const inst = new Float32Array(4 * Math.max(1, plants.length))
    plants.forEach((p, i) => inst.set([p.phase, p.squash, 0, 0], 4 * i))
    const k: Kind = { ...instanced(name, g, plants.length, inst), plants, shape: plants.map(() => ({ flat: 1, tilt: 0, gone: false, scorch: null })) }
    plants.forEach((_, i) => write(k, i))
    k.mesh.thinInstanceBufferUpdated('matrix')
    return k
  }
  /** A plant's matrix: its shape (shrunk by `shrink`), then `extra` (image pixels), into its kind's buffer. */
  const write = (k: Kind, i: number, shrink = 1, extra: Matrix | null = null) => {
    const m = shapeOf(k.plants[i], k.shape[i], k.shape[i].gone ? 0 : shrink)
    ;(extra ? m.multiply(extra) : m).copyToArray(k.matrices, 16 * i)
    const at = shadowed.get(k)
    if (shadows && at) { // (its shadow: as wide as it reaches, flattened with it, a hair before the skirt)
      const p = k.plants[i], r = at.reach * p.scale * (k.shape[i].gone ? 0 : shrink)
      Matrix.Scaling(r, 0.28 * r * k.shape[i].flat, 1).multiply(Matrix.Translation(p.x, p.y + 1, (skirt?.depth(p.x, p.y) ?? 0) + SHADE_Z)).copyToArray(shadows.matrices, 16 * (at.from + i))
      dirty.add(shadowKind)
    }
  }
  const shadowed = new Map<Kind, { reach: number; from: number }>()
  let shadows: { mesh: Mesh; matrices: Float32Array } | null = null
  const palmsBase = kind('palm base', palmParts.base, placed.palms)
  const palmsTop = kind('palm top', palmParts.top, placed.palms)
  const grass = tufts.map((g, v) => kind(`grass ${v}`, g, placed.grass.filter((p) => p.variant === v)))
  const bushes = bushParts.map((g, v) => kind(`bush ${v}`, g, placed.bushes.filter((p) => p.variant === v)))
  const low = [...grass, ...bushes] // (flattened, not broken)
  const stones = kind('rock', rocks, placed.rocks) // (only dug away)
  const kinds = [palmsBase, palmsTop, ...low, stones]
  // (palms falling apart in the script's physics, once it is there: flora-fall.ts)
  const wrecks = placed.palms.length ? createWrecks((name, g, n, chained) => instanced(name, g, n, undefined, chained), placed.palms.length,
    (x, y, z) => surface.solid(x, y, z) && digs.at(x, y)[0] > 0, surface.field.width * SCALE, surface.profile.halfDepth, surface.field.height * SCALE, seed) : null
  const flames = kinds.some((k) => k.plants.length && k !== stones) ? createFlames(scene) : null
  const dirty = new Set<Kind | typeof shadowKind>(), kicked = new Set<Kind>(), scorched = new Set<Kind>()
  if (skirt) {
    let n = 0
    for (const [k, g] of [...grass.map((k, v) => [k, tufts[v]] as const), ...bushes.map((k, v) => [k, bushParts[v]] as const), [stones, rocks] as const]) {
      shadowed.set(k, { reach: reach(g), from: n }); n += k.plants.length
    }
    shadows = { mesh: contactShadow(scene), matrices: new Float32Array(16 * Math.max(1, n)) }
    for (const k of shadowed.keys()) k.plants.forEach((_, i) => write(k, i))
    shadows.mesh.thinInstanceSetBuffer('matrix', shadows.matrices, 16, false)
    shadows.mesh.setEnabled(n > 0)
  }

  // Plants shrinking away.
  type Vanish = { k: Kind; i: number; from: number }
  let vanishing: Vanish[] = []
  const vanish = (k: Kind, i: number, animate: boolean) => {
    if (k.shape[i].gone) return
    if (animate) vanishing.push({ k, i, from: now() })
    else { k.shape[i].gone = true; write(k, i); dirty.add(k) }
  }
  /** A palm's matrix, round (as its bodies fall), and a point `t` (0 … 1) up its trunk in it (image pixels). */
  const roundShape = (i: number) => shapeOf({ ...placed.palms[i], squash: 1 }, palmsTop.shape[i], 1)
  const upTrunk = (i: number, t: number) => Vector3.TransformCoordinates(new Vector3(...spine(t)), roundShape(i))
  /** A palm breaks at the joint nearest the blast at (x, y), or torn out (`uproot`): what is above is thrown away from it. */
  const breakPalm = (i: number, x: number, y: number, animate: boolean, uproot = false) => {
    if (palmsTop.shape[i].gone) return uproot ? vanish(palmsBase, i, animate) : undefined
    if (!animate) { if (uproot) vanish(palmsBase, i, false); return vanish(palmsTop, i, false) }
    const joints = [...Array(PALM.segments - 1).keys()]
    const cut = uproot ? -1 : joints.reduce((a, k) => (Vector3.Distance(upTrunk(i, (k + 1) / PALM.segments), new Vector3(x, y, 0)) <
      Vector3.Distance(upTrunk(i, (a + 1) / PALM.segments), new Vector3(x, y, 0)) ? k : a), 0)
    const com = upTrunk(i, (1 + (cut + 1) / PALM.segments) / 2), at = (k: number) => hash01(seed + 31 * i + k)
    const away = Math.sign(com.x - x) || 1, near = Math.max(0, 1 - Math.hypot(com.x - x, com.y - y) / 300)
    const v = new Vector3(away * (60 + 160 * near + 60 * at(1)), -60 - 120 * near * at(2), 0), spin = away * (0.8 + 1.6 * near + 0.6 * at(3))
    if (!wrecks?.fall(i, placed.palms[i], roundShape(i), cut, com, v, spin, palmsTop.shape[i].scorch)) { if (uproot) vanish(palmsBase, i, true); return vanish(palmsTop, i, true) }
    vanish(palmsBase, i, false); vanish(palmsTop, i, false) // (drawn by its fall now, whole)
  }
  /** Palm `i` shaken by a blast that does not snap it: in its physics from now on, whole (the blast may yet break it); else
   *  the shader's kick. */
  const shakePalm = (i: number, x: number, y: number, radius: number, d: number, t: number) => {
    if (palmsTop.shape[i].gone) return
    if (!wrecks?.fall(i, placed.palms[i], roundShape(i), WHOLE, upTrunk(i, 0.5), Vector3.Zero(), 0, palmsTop.shape[i].scorch)) return kick([palmsBase, palmsTop], i, x, y, radius, d, t)
    vanish(palmsBase, i, false); vanish(palmsTop, i, false) // (drawn by its physics now)
  }
  const dug = (p: Plant, r: number) => digs.at(p.x, p.y)[0] < r

  const layer: FloraLayer = {
    meshes: kinds.filter((k) => k.plants.length).map((k) => k.mesh),
    get shadows() { return shadows?.mesh ?? null },
    dig(x, y, radius, animate) { blast(x, y, radius, animate) },
    wind(strength) { plugin.wind = Math.max(-1, Math.min(1, strength / 100)) },
    water(y) {
      for (const k of kinds) k.plants.forEach((p, i) => { if (p.y > y - WET) vanish(k, i, false) })
    },
    avoid([x, y, w, h]) {
      placed.palms.forEach((p, i) => {
        const r = 0.7 * PALM.frond * p.scale, top = p.y - (PALM.height + 30) * p.scale, cx = p.x + p.lean * PALM.height * p.scale
        if (cx + r > x && cx - r < x + w && p.y + 4 > y && top < y + h) { vanish(palmsBase, i, false); vanish(palmsTop, i, false) }
      })
    },
    usePhysics(physics) { return wrecks?.use(physics, placed.palms.map((p, i) => ({ p, shape: roundShape(i) }))) ?? Promise.resolve() },
    update(t) {
      const dt = Math.max(0, t - clock)
      clock = t
      wrecks?.update(t)
      plugin.sway = Math.max(0, Math.min(1, plugin.sway + (wrecks?.moving ? -CALM : CALM) * dt))
      flames?.update(t)
      plugin.time = t
      vanishing = vanishing.filter((a) => {
        const s = Math.min(1, (t - a.from) / 0.35)
        if (s >= 1) a.k.shape[a.i].gone = true
        write(a.k, a.i, 1 - s * s)
        dirty.add(a.k)
        return s < 1
      })
      for (const k of dirty) (k === shadowKind ? shadows?.mesh : k.mesh)?.thinInstanceBufferUpdated('matrix')
      for (const k of kicked) k.mesh.thinInstanceBufferUpdated('floraKick')
      for (const k of scorched) { k.mesh.thinInstanceBufferUpdated('floraInst'); k.mesh.thinInstanceBufferUpdated('floraBurn') }
      dirty.clear(); kicked.clear(); scorched.clear()
    },
    dispose() {
      wrecks?.dispose()
      flames?.dispose()
      for (const k of kinds) k.mesh.dispose()
      shadows?.mesh.dispose(false, true)
      material.dispose()
      chains?.dispose()
    },
  }

  /** A blast: `animate` false for those dug before the plants were made (their state, at once). */
  function blast(x: number, y: number, radius: number, animate: boolean) {
    const t = now()
    wrecks?.dig(x, y, radius)
    placed.palms.forEach((p, i) => {
      if (palmsBase.shape[i].gone) return
      const top = [p.x + p.lean * PALM.height * p.scale, p.y - PALM.height * p.scale]
      const d = segmentDistance(x, y, p.x, p.y, top[0], top[1]) - radius
      scorch([palmsBase, palmsTop], i, x, y, radius, d, animate, nearest(x, y, p.x, p.y, top[0], top[1]))
      if (dug(p, 3) || d < SNAP * p.scale) breakPalm(i, x, y, animate, dug(p, 3))
      else if (animate && d < SHAKE * radius + SHAKE_PX) shakePalm(i, x, y, radius, d, t)
    })
    if (animate) wrecks?.blast(x, y, radius) // (the tops it broke too)
    stones.plants.forEach((p, i) => { if (dug(p, 10 * p.scale)) vanish(stones, i, animate) })
    for (const k of low) k.plants.forEach((p, i) => {
      if (k.shape[i].gone) return
      const d = Math.hypot(p.x - x, p.y - y) - radius
      if (dug(p, 4 * p.scale)) return vanish(k, i, animate)
      if (d < FLATTEN) {
        Object.assign(k.shape[i], { flat: 0.4, tilt: 0.9 * Math.sign(p.x - x) })
        write(k, i); dirty.add(k)
      }
      scorch([k], i, x, y, radius, d, animate, [p.x, p.y - 6 * p.scale])
      if (d >= FLATTEN && animate && d < SHAKE * radius + SHAKE_PX) if (animate && d < SHAKE * radius + SHAKE_PX) kick([k], i, x, y, radius, d, t + d / 500) // (the ripple, outward)
    })
  }
  /** A plant `d` from a blast's edge scorched, if it is the nearest blast yet: its centre into each kind's frame; alight at
   *  `hit` (its point nearest the blast, image pixels) if near. */
  function scorch(ks: Kind[], i: number, x: number, y: number, radius: number, d: number, animate: boolean, hit: number[]) {
    const p = ks[0].plants[i], was = ks[0].shape[i].scorch, depth = (s: Scorch) => s.reach - Math.hypot(p.x - s.x, p.y - s.y)
    const reach = radius + SCORCH
    if (d >= SCORCH || (was && depth(was) > depth({ x, y, reach, t: 0 }))) return
    for (const k of ks) {
      const s = k.shape[i].scorch = { x, y, reach, t: animate ? now() : -1e4 }
      const c = Vector3.TransformCoordinates(new Vector3(x, y, 0), Matrix.Invert(shapeOf(k.plants[i], k.shape[i], 1)))
      k.burns.set([c.x, c.y, c.z, reach], 4 * i); k.inst[4 * i + 2] = s.t
      scorched.add(k)
    }
    if (animate && d < FIRE) flames?.light(hit[0], hit[1], p.z, ks[0] === palmsBase ? p.scale : 0.5 * p.scale, now())
  }
  function kick(ks: Kind[], i: number, x: number, y: number, radius: number, d: number, start: number) {
    const p = ks[0].plants[i], l = Math.hypot(p.x - x, p.y - 40 - y) || 1
    const strength = Math.min(2.5, radius / 25) * (1 - d / (SHAKE * radius + SHAKE_PX))
    for (const k of ks) { k.kicks.set([(p.x - x) / l, (p.y - 40 - y) / l, strength, start], 4 * i); kicked.add(k) }
  }

  return layer
}

/** A soft shadow, unit radius, on the plane (its centre darkest): its instances placed under plants. */
function contactShadow(scene: Scene): Mesh {
  const mesh = new Mesh('flora shadows', scene), n = 20, positions = [0, 0, 0], colors = [0, 0, 0, 0.32], indices: number[] = []
  for (let k = 0; k < n; k++) {
    positions.push(Math.cos((2 * Math.PI * k) / n), Math.sin((2 * Math.PI * k) / n), 0); colors.push(0, 0, 0, 0)
    indices.push(0, 1 + k, 1 + ((k + 1) % n))
  }
  Object.assign(new VertexData(), { positions, colors, indices }).applyToMesh(mesh, false)
  const material = new StandardMaterial('flora shadows', scene)
  Object.assign(material, { disableLighting: true, backFaceCulling: false, diffuseColor: Color3.Black(), disableDepthWrite: true })
  Object.assign(mesh, { material, hasVertexAlpha: true, isPickable: false, alwaysSelectAsActiveMesh: true })
  return mesh
}

/** A plant's transform: its size, its turn, flattened and tilted (a blast), its lean, its depth squashed, at its root. */
function shapeOf(p: Plant, shape: { flat: number; tilt: number }, shrink: number): Matrix {
  return Matrix.Scaling(p.scale * shrink, p.scale * shrink * shape.flat, p.scale * shrink)
    .multiply(Matrix.RotationY(p.yaw)).multiply(Matrix.RotationZ(shape.tilt))
    .multiply(Matrix.FromValues(1, 0, 0, 0, -p.lean, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1))
    .multiply(Matrix.Scaling(1, 1, p.squash)).multiply(Matrix.Translation(p.x, p.y, p.z))
}

/** The point of segment a … b nearest p. */
function nearest(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)))
  return [ax + t * dx, ay + t * dy]
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const [x, y] = nearest(px, py, ax, ay, bx, by)
  return Math.hypot(px - x, py - y)
}

/** The map's palette: from its merged images (RGBA), the one with the most green (its palm); else Island's. */
export function floraPalette(images: { data: ArrayLike<number> }[]): Palette {
  let best: Palette | null = null, most = 0
  for (const { data: px } of images) {
    let green = 0
    for (let k = 0; k < px.length; k += 4) if (px[k + 3] > 200 && px[k + 1] > px[k] * 1.1 && px[k + 1] > px[k + 2] * 1.2) green++
    const found = green > most ? palette(px) : null
    if (found) { best = found; most = green }
  }
  return best ?? PALETTE
}

// ---- The look: a plugin on a StandardMaterial without its lighting (flora.glsl) ----

/** flora.glsl's sections, its constants filled in. */
const SECTIONS = new Map([...SOURCE.matchAll(/^\/\/\/\/ ([\w -]+)\n([\s\S]*?)(?=^\/\/\/\/ |(?![\s\S]))/gm)]
  .map(([, name, body]) => [name.trim(), body.replace(/\$([A-Z0-9]+)/g, (_, k) => CONSTANTS[k])]))

const UNIFORMS = ['floraWind', 'floraTrunk', 'floraFrond', 'floraGrass', 'floraGrassDark', 'floraOutline', 'floraRock']

class FloraPlugin extends MaterialPluginBase {
  /** Seconds, for the wind and the blasts' impulses; the wind (−1 … 1); how much of its sway shows (0 … 1). */
  time = 0
  wind = 0
  sway = 1
  /** `chain`: its meshes are fronds drawn along chains (flora-fall.ts: their buffers CHAIN). */
  constructor(material: Material, readonly colors: Palette, readonly chain = false) {
    super(material, 'Flora', 210, { FLORA: false, FLORA_CHAIN: false })
    this._enable(true)
  }
  override getClassName() { return 'FloraPlugin' }
  override isCompatible() { return true }
  override prepareDefines(defines: Record<string, unknown>) { defines.FLORA = true; defines.FLORA_CHAIN = this.chain }
  override getAttributes(attributes: string[]) { for (const a of ['normal', 'floraLook', 'floraInst', 'floraKick', 'floraBurn', ...(this.chain ? CHAIN : [])]) if (!attributes.includes(a)) attributes.push(a) }
  override getUniforms(language: ShaderLanguage = ShaderLanguage.GLSL) {
    const declare = SECTIONS.get(`uniforms ${language === ShaderLanguage.WGSL ? 'wgsl' : 'glsl'}`)!
    return { ubo: UNIFORMS.map((name) => ({ name, size: 4, type: 'vec4' })), vertex: declare, fragment: declare }
  }
  override bindForSubMesh(ubo: UniformBuffer) {
    ubo.updateFloat4('floraWind', this.time, this.sway * (0.4 + 0.8 * Math.abs(this.wind)), this.sway * 0.6 * this.wind, 0)
    const c = this.colors
    for (const [name, rgb] of [['floraTrunk', c.trunk], ['floraFrond', c.frond], ['floraGrass', c.grass], ['floraGrassDark', c.grassDark], ['floraOutline', c.outline], ['floraRock', c.rock]] as const)
      ubo.updateFloat4(name, rgb[0], rgb[1], rgb[2], 1)
  }
  override getCustomCode(shaderType: string, language: ShaderLanguage = ShaderLanguage.GLSL): Record<string, string> | null {
    const lang = language === ShaderLanguage.WGSL ? 'wgsl' : 'glsl', own = (name: string) => SECTIONS.get(`${name} ${lang}`)!
    if (shaderType === 'vertex') return { CUSTOM_VERTEX_DEFINITIONS: own('vertex-definitions'), CUSTOM_VERTEX_UPDATE_POSITION: own('vertex-position'), CUSTOM_VERTEX_UPDATE_WORLDPOS: own('vertex-worldpos') }
    if (shaderType !== 'fragment') return null
    return { CUSTOM_FRAGMENT_DEFINITIONS: own('fragment-definitions'), CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: (lang === 'wgsl' ? toWgsl : toGlsl)(SECTIONS.get('main')!) }
  }
}
