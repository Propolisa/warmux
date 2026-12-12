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
//    (flora-fall.ts); without it, as a tiny rigid body in the plane of the
//    view (gravity, spin, bounces, settling on the solid at its depth), lies
//    a while, then shrinks away. Dug from under them, plants shrink away.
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
import type { DigField } from './digs'
import { placeFront, type Skirt } from './skirt'
import { CHAIN, createWrecks } from './flora-fall'
import type { Physics } from './physics'
import { bush, rock, PALETTE, PALM, palette, palm, placeFlora, reach, tallness, tuft, VARIANTS, type Flora, type Geometry, type Palette, type Plant, type Rect, type Surface } from './flora'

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
  /** The script's physics world (once there): palms' tops fall apart in it (else as before, in the view's plane). */
  usePhysics(physics: Physics): void
  /** Each frame, at game time `t` (seconds): the wind, the falling tops (in fixed steps: the same on every page). */
  update(t: number): void
  dispose(): void
}

/** Breaking: within this of a blast's edge a palm snaps (pixels); shaken out to SHAKE radii plus SHAKE_PX. */
const SNAP = 26, FLATTEN = 28, SHAKE = 4, SHAKE_PX = 140
/** Falling tops at once at most; their fall's limits (s); gravity (pixels/s²). */
const FALLING = 4, FALL = 4, LIE = 6, VANISH = 0.8, GRAVITY = 700
/** A plant this near the water's top goes (pixels: its waves rise and fall about so much). */
const WET = 12
/** A contact shadow's place: this much before the skirt (pixels). */
const SHADE_Z = -0.5
/** The shadows' buffer, as a kind marked dirty. */
const shadowKind = 'shadows' as const
/** The falls' integration step (s). */
const STEP = 1 / 120

type Kind = {
  mesh: Mesh; plants: Plant[]
  matrices: Float32Array; kicks: Float32Array
  /** Each plant's own transform, the static one (flattened, tilted). */
  shape: { flat: number; tilt: number; gone: boolean }[]
}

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
  let clock = 0, simulated = 0 // (game time, seconds: now, and how far the falls are integrated)
  const now = () => clock

  /** `g` drawn as `n` thin instances (none: the mesh not drawn, else it would be), each its matrix, its [phase, squash, …]
   *  (`fixed`: never changed) and its blast's impulse; written by whoever made it, before it is drawn or then marked updated.
   *  `chained`: in the chains' material, each instance's chain too (CHAIN's buffers), its matrix the identity. */
  let chains: StandardMaterial | null = null
  const instanced = (name: string, g: Geometry, n: number, inst = new Float32Array(4 * Math.max(1, n)), fixed = false, chained = false) => {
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
    mesh.thinInstanceSetBuffer('floraInst', inst, 4, fixed)
    mesh.thinInstanceSetBuffer('floraKick', kicks, 4, false)
    const chain = chained ? CHAIN.map((a) => { const b = new Float32Array(4 * Math.max(1, n)); mesh.thinInstanceSetBuffer(a, b, 4, false); return b }) : []
    mesh.setEnabled(n > 0)
    return { mesh, matrices, kicks, inst, chain }
  }
  const kind = (name: string, g: Geometry, plants: Plant[]): Kind => {
    const inst = new Float32Array(4 * Math.max(1, plants.length))
    plants.forEach((p, i) => inst.set([p.phase, p.squash, 0, 0], 4 * i))
    const k: Kind = { ...instanced(name, g, plants.length, inst, true), plants, shape: plants.map(() => ({ flat: 1, tilt: 0, gone: false })) }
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
  // (a palm's top falling apart in the script's physics, once it is there: flora-fall.ts)
  const wrecks = placed.palms.length ? createWrecks((name, g, n, chained) => instanced(name, g, n, undefined, false, chained), palmParts.pieces,
    (x, y, z) => surface.solid(x, y, z) && digs.at(x, y)[0] > 0, surface.profile.halfDepth, surface.field.height * 2, seed) : null
  const dirty = new Set<Kind | typeof shadowKind>(), kicked = new Set<Kind>()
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

  // Motions under way: a plant shrinking away, a falling top.
  type Vanish = { k: Kind; i: number; from: number }
  type Fall = { i: number; from: number; com: Vector3; at: Vector3; v: Vector3; angle: number; spin: number; still: number; rest: number }
  let vanishing: Vanish[] = []
  let falling: Fall[] = []
  const vanish = (k: Kind, i: number, animate: boolean) => {
    if (k.shape[i].gone) return
    if (animate) vanishing.push({ k, i, from: now() })
    else { k.shape[i].gone = true; write(k, i); dirty.add(k) }
  }
  /** Where a palm's top (its trunk from the break up, its crown) is in its fall's frame: points of it, image pixels. */
  const pointOf = (i: number, local: number[]) => Vector3.TransformCoordinates(new Vector3(...local), shapeOf(placed.palms[i], palmsTop.shape[i], 1))
  const probes = (i: number) => {
    const top = -PALM.height, r = 0.6 * PALM.frond
    return [[0, -PALM.height * (PALM.snap / PALM.segments), 0], [5, top, 0], [5 - r, top + 25, 0], [5 + r, top + 25, 0], [5, top - 25, 0]].map((p) => pointOf(i, p))
  }
  const breakPalm = (i: number, x: number, y: number, animate: boolean) => {
    if (palmsTop.shape[i].gone) return
    if (!animate || falling.length >= FALLING) return vanish(palmsTop, i, animate)
    const com = pointOf(i, [5, -0.85 * PALM.height, 0]), at = (k: number) => hash01(seed + 31 * i + k)
    const away = Math.sign(com.x - x) || 1, near = Math.max(0, 1 - Math.hypot(com.x - x, com.y - y) / 300)
    const v = new Vector3(away * (60 + 160 * near + 60 * at(1)), -60 - 120 * near * at(2), 0), spin = away * (0.8 + 1.6 * near + 0.6 * at(3))
    if (wrecks?.fall(placed.palms[i], shapeOf(placed.palms[i], palmsTop.shape[i], 1), com, v, spin)) return vanish(palmsTop, i, false)
    falling.push({ i, from: now(), com, at: com.clone(), v, angle: 0, spin, still: 0, rest: 0 })
  }
  const solid = (q: Vector3, z: number) => surface.solid(q.x, q.y, z) && digs.at(q.x, q.y)[0] > 0
  const dug = (p: Plant, r: number) => digs.at(p.x, p.y)[0] < r

  const layer: FloraLayer = {
    meshes: kinds.filter((k) => k.plants.length).map((k) => k.mesh),
    get shadows() { return shadows?.mesh ?? null },
    dig(x, y, radius, animate) { blast(x, y, radius, animate) },
    wind(strength) { plugin.wind = Math.max(-1, Math.min(1, strength / 100)) },
    water(y) {
      wrecks?.water(y)
      for (const k of kinds) k.plants.forEach((p, i) => { if (p.y > y - WET) vanish(k, i, false) })
    },
    avoid([x, y, w, h]) {
      placed.palms.forEach((p, i) => {
        const r = 0.7 * PALM.frond * p.scale, top = p.y - (PALM.height + 30) * p.scale, cx = p.x + p.lean * PALM.height * p.scale
        if (cx + r > x && cx - r < x + w && p.y + 4 > y && top < y + h) { vanish(palmsBase, i, false); vanish(palmsTop, i, false) }
      })
    },
    usePhysics(physics) { wrecks?.use(physics) },
    update(t) {
      clock = t
      wrecks?.update(t)
      plugin.time = t
      vanishing = vanishing.filter((a) => {
        const s = Math.min(1, (t - a.from) / 0.35)
        if (s >= 1) a.k.shape[a.i].gone = true
        write(a.k, a.i, 1 - s * s)
        dirty.add(a.k)
        return s < 1
      })
      // (from the last step integrated: whole steps of STEP, none skipped over a long gap but the last half second's)
      simulated = t < simulated - 1 ? t : Math.max(simulated, t - 0.5) // (back in time: a replay sought)
      const steps = Math.max(0, Math.floor((t - simulated) / STEP))
      simulated += steps * STEP
      falling = falling.filter((f) => step(f, t, steps))
      for (const k of dirty) (k === shadowKind ? shadows?.mesh : k.mesh)?.thinInstanceBufferUpdated('matrix')
      for (const k of kicked) k.mesh.thinInstanceBufferUpdated('floraKick')
      dirty.clear(); kicked.clear()
    },
    dispose() {
      wrecks?.dispose()
      for (const k of kinds) k.mesh.dispose()
      shadows?.mesh.dispose(false, true)
      material.dispose()
      chains?.dispose()
    },
  }

  // A falling top, one frame: integrated in steps of at most 1/120 s; false once gone.
  function step(f: Fall, t: number, steps: number): boolean {
    const p = placed.palms[f.i]
    if (f.rest && t - f.rest > LIE) {
      const s = Math.min(1, (t - f.rest - LIE) / VANISH)
      place(f, 1 - s)
      if (s >= 1) { palmsTop.shape[f.i].gone = true; write(palmsTop, f.i); dirty.add(palmsTop) }
      return s < 1
    }
    if (!f.rest) {
      for (let n = steps, h = STEP; n > 0; n--) {
        f.v.y += GRAVITY * h
        f.at.addInPlace(f.v.scale(h))
        f.angle += f.spin * h
        // Resting on the solid at the palm's depth (or the image's bottom): pushed out, bounced, rubbed, turned toward lying.
        const pts = probes(f.i).map((q) => fallen(f, q))
        const under = pts.filter((q) => q.y > surface.field.height * 2 - 2 || solid(q, p.z))
        if (under.length) {
          let lift = 0
          while (lift < 60 && pts.some((q) => q.y - lift > surface.field.height * 2 - 2 || solid(new Vector3(q.x, q.y - lift, 0), p.z))) lift += 1
          f.at.y -= lift
          if (f.v.y > 0) f.v.y *= -0.25
          f.v.x *= 0.8
          const c = under.reduce((s, q) => s + q.x, 0) / under.length
          f.spin = 0.85 * f.spin + 0.9 * Math.sign(f.at.x - c) * Math.min(1, Math.abs(f.at.x - c) / 30)
        }
        f.spin *= 0.995
      }
      const moving = f.v.length() > 25 || Math.abs(f.spin) > 0.4
      f.still = moving ? 0 : f.still + steps * STEP
      if (f.still > 0.3 || t - f.from > FALL) f.rest = t
    }
    place(f, 1)
    return true
  }
  /** A point of the top where its fall has taken it: turned about its centre of mass, moved with it. */
  function fallen(f: Fall, q: Vector3) {
    const dx = q.x - f.com.x, dy = q.y - f.com.y, c = Math.cos(f.angle), s = Math.sin(f.angle)
    return new Vector3(f.at.x + c * dx - s * dy, f.at.y + s * dx + c * dy, q.z)
  }
  function place(f: Fall, shrink: number) {
    // (about the centre of mass: turned in the view's plane, z kept)
    const m = Matrix.Translation(-f.com.x, -f.com.y, 0).multiply(Matrix.RotationZ(f.angle)).multiply(Matrix.Translation(f.at.x, f.at.y, 0))
    write(palmsTop, f.i, shrink, m)
    dirty.add(palmsTop)
  }

  /** A blast: `animate` false for those dug before the plants were made (their state, at once). */
  function blast(x: number, y: number, radius: number, animate: boolean) {
    const t = now()
    wrecks?.dig(x, radius)
    if (animate) wrecks?.blast(x, y, radius)
    placed.palms.forEach((p, i) => {
      if (palmsBase.shape[i].gone) return
      const top = [p.x + p.lean * PALM.height * p.scale, p.y - PALM.height * p.scale]
      const d = segmentDistance(x, y, p.x, p.y, top[0], top[1]) - radius
      if (dug(p, 3)) { vanish(palmsBase, i, animate); breakPalm(i, x, y, animate) } else if (d < SNAP * p.scale) breakPalm(i, x, y, animate)
      else if (animate && d < SHAKE * radius + SHAKE_PX) kick([palmsBase, palmsTop], i, x, y, radius, d, t)
    })
    stones.plants.forEach((p, i) => { if (dug(p, 10 * p.scale)) vanish(stones, i, animate) })
    for (const k of low) k.plants.forEach((p, i) => {
      if (k.shape[i].gone) return
      const d = Math.hypot(p.x - x, p.y - y) - radius
      if (dug(p, 4 * p.scale)) vanish(k, i, animate)
      else if (d < FLATTEN) {
        Object.assign(k.shape[i], { flat: 0.4, tilt: 0.9 * Math.sign(p.x - x) })
        write(k, i); dirty.add(k)
      } else if (animate && d < SHAKE * radius + SHAKE_PX) kick([k], i, x, y, radius, d, t + d / 500) // (the ripple, outward)
    })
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

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(px - ax - t * dx, py - ay - t * dy)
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
  /** Seconds, for the wind and the blasts' impulses; the wind (−1 … 1). */
  time = 0
  wind = 0
  /** `chain`: its meshes are fronds drawn along chains (flora-fall.ts: their buffers CHAIN). */
  constructor(material: Material, readonly colors: Palette, readonly chain = false) {
    super(material, 'Flora', 210, { FLORA: false, FLORA_CHAIN: false })
    this._enable(true)
  }
  override getClassName() { return 'FloraPlugin' }
  override isCompatible() { return true }
  override prepareDefines(defines: Record<string, unknown>) { defines.FLORA = true; defines.FLORA_CHAIN = this.chain }
  override getAttributes(attributes: string[]) { for (const a of ['normal', 'floraLook', 'floraInst', 'floraKick', ...(this.chain ? CHAIN : [])]) if (!attributes.includes(a)) attributes.push(a) }
  override getUniforms(language: ShaderLanguage = ShaderLanguage.GLSL) {
    const declare = SECTIONS.get(`uniforms ${language === ShaderLanguage.WGSL ? 'wgsl' : 'glsl'}`)!
    return { ubo: UNIFORMS.map((name) => ({ name, size: 4, type: 'vec4' })), vertex: declare, fragment: declare }
  }
  override bindForSubMesh(ubo: UniformBuffer) {
    ubo.updateFloat4('floraWind', this.time, 0.4 + 0.8 * Math.abs(this.wind), 0.6 * this.wind, 0)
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
