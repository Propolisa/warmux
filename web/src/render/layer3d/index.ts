// A map's 3D parts in the world renderer's Babylon scene (docs/ARCHITECTURE.md
// "3D layers"): loaded lazily by the renderer when the engine says the map
// has some (Module.ground3d, engine/src/web/ground3d.cpp). Each part's model
// is a glb (the map's file, or its generator's, made from the shapes the
// engine drew) loaded by Babylon's glTF loader (loaded with it, glTF only),
// in the ground's pixels (x right, y down, z away from the viewer, as the
// renderer's world), drawn with the flat material of material.ts (its own
// light, no scene lights).
import type { Scene } from '@babylonjs/core/scene.js'
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { Color3 } from '@babylonjs/core/Maths/math.color.js'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js'
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js'
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js'
import { Constants } from '@babylonjs/core/Engines/constants.js'
import { readLook, readParts, readScene, sideOf, type Generator, type Part, type Side } from './contract'
import { DigField } from './digs'
import { preloadPhysics } from './physics'
import { Layer3dPlugin, type Band, type Profile } from './material'
import { make, type Job, type Made } from './generators'
import { Surface, type Rect } from './flora'
import { pictures, runScript, type SceneContext, type SceneScript } from './script'
import { SCENES } from '../../../maps'
import type { Dig, Geometry } from './carve'
import type { CarveReply, CarveRequest } from './carve-worker'

/** What the layer needs of the engine's Module. */
export type Layer3dModule = {
  ground3d?: { dir: string; shapes: string } | null
  /** What a game's loading waits for (babylon.ts sets it): the map's 3D parts made, its scene script ready. */
  layer3dReady?: () => Promise<void>
  FS: { readFile(path: string, options?: { encoding: 'utf8' }): Uint8Array & string }
  /** The game's time as drawn (ms), and its events (a map's scene script hears them, script.ts). */
  gameTime?: number
  onEngineEvent?: (type: string, json?: string) => void
}

/** A renderer's layer, as layers.ts has it: its name and its pixels' map to view pixels (a b c d tx ty). */
export type PlacedLayer = { name: string; m: ArrayLike<number> }

export type Layer3d = {
  /** The map's parts made for a ground `width` × `height` (Module.ground3d's: once for it, the same promise again):
   *  settled once they are, its scene script ready (its physics, say) and their shaders compiled. */
  load(width: number, height: number): Promise<void>
  /** A new ground, `width` × `height`, its image's pixel (0, 0) at (x, y) in it: the map's parts are made (async). */
  ground(width: number, height: number, x: number, y: number): void
  /** A circle dug (GROUND_DIG: the ground's pixel centres): cut through z, then carved (carve.ts). */
  dig(x: number, y: number, radius: number, border: number): void
  /** An image merged into the ground (GROUND_IMAGE, its image's pixels): for the map's scene script. */
  merged(x: number, y: number, width: number, height: number): void
  /** The water's top as drawn (the ground's pixels): for the map's scene script. */
  water(y: number): void
  /** Where `layer` is this frame, its depth in the world at `worldZ`: its parts follow it. */
  place(layer: PlacedLayer, worldZ: number): void
  /**
   * The parts' meshes: behind the play plane, across it (drawn with the ground) and in front (with the objects).
   * Behind and across never hide the play plane's objects (characters, weapons, particles, the interface): the
   * renderer clears the depth after them. Only front parts are depth-tested against the objects. X-rayed: a
   * scene script's in front of the plane (script.ts `front`), drawn with the ground (behind the objects), then again
   * over them, faint (`xray`).
   */
  readonly meshes: { behind: AbstractMesh[]; plane: AbstractMesh[]; front: AbstractMesh[]; xray: AbstractMesh[] }
  /** The x-rayed meshes drawn as they are (false) or faint (true: their nearest faces only, see-through). */
  xray(faint: boolean): void
  /** No parts (the map has none). */
  clear(): void
  dispose(): void
}

/** How much of an x-rayed mesh shows over the objects. */
const XRAY = 0.25

/** A part's mesh being carved: its chunks' meshes, once made (null: carved away). */
type Carving = { mesh: Mesh; side: Side; node: TransformNode; chunks: (Mesh | null)[] }

/** The thing a part's model is placed by: its layer, its offset in it. */
type Placed = { part: Part; node: TransformNode }
/** What a glb's material says of its look (glb.ts writes it). */
type Extras = { band?: Band; profile?: Profile }

/** `quality`: the Quality's level, for a map's scene script. */
export async function createLayer3d(scene: Scene, module: Layer3dModule, { quality = 'high' as SceneContext['quality'] } = {}): Promise<Layer3d> {
  const meshes = { behind: [] as AbstractMesh[], plane: [] as AbstractMesh[], front: [] as AbstractMesh[], xray: [] as AbstractMesh[] }
  let placed: Placed[] = [], origin = [0, 0], serial = 0
  let digs: DigField | null = null, digTexture: RawTexture | null = null, dirty = false
  const plugins: Layer3dPlugin[] = [], fields: RawTexture[] = []
  let plane: { plugin: Layer3dPlugin; color: Color3 } | null = null // (the play plane's part's look: a script's relief's in front of it)
  // The craters' carving (carve-worker.ts): its worker, the parts it has, the digs not yet sent, those seen.
  let carver: Worker | null = null, digging: Dig[] = []
  const carvings: Carving[] = [], dug = new Set<string>()
  // The map's scene script (script.ts), and what it is to hear of the time before it ran.
  let script: SceneScript | null = null
  const past = { digs: [] as [number, number, number][], rects: [] as Rect[], water: Infinity }
  const heard = module.onEngineEvent, hear = (type: string, json?: string) => { heard?.(type, json); script?.engineEvent(type, json) }
  module.onEngineEvent = hear

  let loadedFor: object | null = null, ready = Promise.resolve()
  const clear = () => {
    serial++
    loadedFor = null
    for (const p of placed) p.node.dispose(false, true)
    placed = []
    meshes.behind.length = meshes.plane.length = meshes.front.length = meshes.xray.length = 0
    plugins.length = 0
    plane = null
    digTexture?.dispose()
    digs = digTexture = null
    for (const t of fields.splice(0)) t.dispose()
    carver?.terminate()
    carver = null
    carvings.length = digging.length = 0
    dug.clear()
    script?.dispose()
    script = null
    past.digs = []; past.rects = []; past.water = Infinity
  }

  /** Carves `mesh` (one with a mask: on the play plane) as digs come; its chunks then drawn instead. */
  const carve = (mesh: Mesh, side: Side, node: TransformNode) => {
    carver ??= startCarver()
    if (!carver) return
    const part = carvings.push({ mesh, side, node, chunks: [] }) - 1
    const v = VertexData.ExtractFromMesh(mesh)
    v.transform(mesh.computeWorldMatrix(true)) // (its part's pixels: the part not placed yet)
    const f = (a: ArrayLike<number> | null) => Float32Array.from(a ?? [])
    const geometry: Geometry = { positions: f(v.positions), normals: f(v.normals), uvs: f(v.uvs), uvs2: f(v.uvs2), indices: Uint32Array.from(v.indices ?? []) }
    carver.postMessage({ part, geometry } satisfies CarveRequest, [geometry.positions.buffer, geometry.normals.buffer, geometry.uvs.buffer, geometry.uvs2.buffer, geometry.indices.buffer])
  }

  const startCarver = () => {
    if (typeof Worker === 'undefined') return null
    const worker = new Worker(new URL('./carve-worker.ts', import.meta.url), { type: 'module' })
    worker.onerror = (e) => console.warn('[warmux] 3D craters:', e.message)
    worker.onmessage = (e: MessageEvent<CarveReply>) => {
      if (worker !== carver) return
      for (const { part, count, chunks } of e.data.parts) {
        const c = carvings[part], list = meshes[c.side]
        if (!c.chunks.length) { // its chunks drawn instead of it (as it is, till they are)
          c.chunks = Array.from({ length: count }, (_, k) => Object.assign(new Mesh(`${c.mesh.name} ${k}`, scene), {
            parent: c.node, material: c.mesh.material, isPickable: false, alwaysSelectAsActiveMesh: true }))
          list.splice(list.indexOf(c.mesh), 1, ...(c.chunks as Mesh[]))
          c.mesh.dispose(false, false)
        }
        for (const { index, geometry: g } of chunks) {
          const chunk = c.chunks[index]
          if (!chunk) continue
          if (!g.indices.length) { list.splice(list.indexOf(chunk), 1); chunk.dispose(); c.chunks[index] = null; continue }
          Object.assign(new VertexData(), g).applyToMesh(chunk)
        }
      }
      for (const [x, y, radius] of e.data.digs) digs?.carve(x, y, radius)
      dirty = true
    }
    return worker
  }

  /** A material as the play plane's part looks, its holes cut alike (no texture of its own: the part's is the part's); `top`:
   *  all of it one colour, its pattern's base colour times `top` (rgb; no pattern to shade: cheap), or with `pattern` its
   *  pattern and band, their colours times `top`. */
  const skin = (top?: [number, number, number], { pattern: patterned = false } = {}) => {
    if (!plane) return null
    const material = new StandardMaterial('layer3d skin', scene)
    Object.assign(material, { backFaceCulling: false, disableLighting: true, diffuseColor: plane.color.clone() })
    const plugin = new Layer3dPlugin(material), { band, pattern, digs } = plane.plugin, base = pattern?.colors[0] ?? band.color
    const tint = (c: [number, number, number]) => c.map((v, k) => v * (top?.[k] ?? 1)) as [number, number, number]
    Object.assign(plugin, top && !patterned ? { band: { color: tint(base), width: 1e9 }, pattern: null }
      : { band: { ...band, color: tint(band.color) }, pattern: pattern && { ...pattern, colors: pattern.colors.map(tint) } }, { digs, front: true })
    return material
  }

  /** The map's parts (once for Module.ground3d's ground: the same promise again). */
  const prepare = (width: number, height: number): Promise<void> => {
    const at = module.ground3d
    if (at && at === loadedFor) return ready
    clear()
    if (!at) return (ready = Promise.resolve())
    loadedFor = at
    void preloadPhysics().catch(() => {}) // (in parallel with the map's parts: a script's physics there at once)
    digs = new DigField(width, height)
    digTexture = new RawTexture(digs.data, digs.width, digs.height, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE)
    digTexture.wrapU = digTexture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE
    const mine = serial
    let surface: Surface | null = null
    ready = (async () => {
      const xml = module.FS.readFile(`${at.dir}config.xml`, { encoding: 'utf8' })
      for (const part of readParts(xml).filter((p) => p.kind === '3d')) {
        const { glb, field: f } = await model(module, at, xml, part)
        if (mine !== serial) return // another ground came meanwhile
        const loaded = await load(scene, glb)
        if (mine !== serial) return loaded.dispose(false, true)
        const look = loaded.metadata as Extras
        // A generated solid's profile, for its normals (material.ts).
        let profile: Layer3dPlugin['profile'] = null
        if (look.profile && f) {
          const texture = new RawTexture(f.data, f.width, f.height, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE)
          texture.wrapU = texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE
          fields.push(texture)
          profile = { profile: look.profile, texture, width: f.width, height: f.height }
          surface ??= new Surface(f, look.profile)
        }
        for (const mesh of loaded.getChildMeshes().filter((m) => m.getTotalVertices() > 0)) {
          const plugin = flat(mesh, look)
          plugin.pattern = part.pattern && { ...part.pattern, seed: look.profile?.seed ?? 0 }
          plugin.profile = profile
          plugin.onPlane = !!part.mask // (the play plane's: nothing of it before the plane)
          plugin.digs = part.mask && digTexture ? { texture: digTexture as BaseTexture, width: digs!.width, height: digs!.height } : null
          plugins.push(plugin)
          if (part.mask) plane ??= { plugin, color: (mesh.material as StandardMaterial).diffuseColor }
          const where = side(part, mesh)
          meshes[where].push(mesh)
          if (part.mask && mesh instanceof Mesh) carve(mesh, where, loaded)
        }
        placed.push({ part, node: loaded })
      }
      const name = readScene(xml), source = name ? SCENES[name] : null
      if (name && !source) console.warn(`[warmux] no scene script "${name}" (web/maps/index.ts)`)
      if (!name || !source) return await warm()
      const files = [...xml.matchAll(/<surface\b[^>]*name="element_\d+"[^>]*file="([^"]+)"/g)].map((m) => ({ file: m[1], bytes: module.FS.readFile(`${at.dir}${m[1]}`) }))
      const [code, elements] = await Promise.all([source(), pictures(files)])
      if (mine !== serial) return
      const map = { name, width, height, seed: surface?.profile.seed ?? hashName(name), readFile: (file: string) => module.FS.readFile(`${at.dir}${file}`), elements, surface, digs: digs!, skin }
      script = runScript(scene, code, map, quality, past, meshes)
      await script?.ready
      if (mine === serial) await warm()
    })().catch((err) => console.warn('[warmux] 3D layer:', err))
    return ready
  }
  /** Every part's and the script's meshes' shaders compiled (not on their first frames: no hitch then). */
  const warm = () => Promise.all([...meshes.behind, ...meshes.plane, ...meshes.front, ...meshes.xray]
    .map((m) => m.material?.forceCompilationAsync(m).catch(() => {}))).then(() => {})

  return {
    meshes,
    xray(faint) {
      for (const m of meshes.xray) {
        m.visibility = faint ? XRAY : 1
        if (m.material) m.material.needDepthPrePass = faint
      }
    },
    clear,
    load: prepare,
    ground(width, height, x, y) {
      origin = [x, y]
      void prepare(width, height)
    },
    dig(x, y, radius, border) {
      if (!digs) return
      digs.dig(x - origin[0], y - origin[1], radius, border) // (in the image's pixels, as the parts' models)
      dirty = true
      const key = `${x} ${y} ${radius}`
      if (!dug.has(key)) { dug.add(key); digging.push([x - origin[0], y - origin[1], radius]) } // (sent again: carved once)
      if (script) script.dig(x - origin[0], y - origin[1], radius)
      else past.digs.push([x - origin[0], y - origin[1], radius])
    },
    merged(x, y, width, height) {
      if (script) script.merged([x, y, width, height])
      else past.rects.push([x, y, width, height])
    },
    water(y) {
      y -= origin[1]
      if (y >= past.water) return // (it only rises)
      past.water = y
      script?.water(y)
    },
    place(layer, worldZ) {
      if (dirty && digs && digTexture) { digTexture.update(digs.data); dirty = false }
      if (digging.length && carver) { carver.postMessage({ digs: digging } satisfies CarveRequest); digging = [] } // (a frame's together)
      const m = layer.m
      // A layer's pixels offset by (ox, oy) to the view (z scaled as x: as thick at any zoom).
      const at = (ox: number, oy: number) => Matrix.FromValues(m[0], m[1], 0, 0, m[2], m[3], 0, 0, 0, 0, Math.hypot(m[0], m[1]), 0,
        m[0] * ox + m[2] * oy + m[4], m[1] * ox + m[3] * oy + m[5], worldZ, 1)
      for (const { part, node } of placed) {
        if (part.layer !== layer.name) continue
        // The part's pixels to the layer's (its offset, and the ground's origin), then to the view.
        node.freezeWorldMatrix(part.layer === 'ground' ? at(origin[0] + part.x, origin[1] + part.y) : at(part.x, part.y))
        for (const mesh of node.getChildMeshes()) mesh.computeWorldMatrix(true)
      }
      if (layer.name === 'ground') script?.frame(at(origin[0], origin[1]), (module.gameTime ?? 0) / 1000)
    },
    dispose() {
      clear()
      if (module.onEngineEvent === hear) module.onEngineEvent = heard
    },
  }
}

/** A part's glb: its file, or its generator's from the engine's shapes (with its profile field), made by a worker. */
async function model(module: Layer3dModule, at: { dir: string; shapes: string }, xml: string, part: Part): Promise<{ glb: Uint8Array; field: Made['field'] | null }> {
  if (part.model && 'file' in part.model) return { glb: module.FS.readFile(`${at.dir}${part.model.file}`), field: null }
  if (part.mask !== 'shapes') throw new Error('a generated part needs the shapes (an image mask is for a file model)')
  const file = module.FS.readFile(at.shapes).slice() // (its own buffer: handed over)
  const job: Job = { generator: (part.model as { generator: Generator }).generator, shapes: file, look: readLook(xml), depth: part.depth }
  if (typeof Worker === 'undefined') return make(job) // (no worker: here)
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  try {
    return await new Promise<Made>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<Made>) => resolve(e.data)
      worker.onerror = (e) => reject(new Error(e.message))
      worker.postMessage(job, [file.buffer])
    })
  } finally { worker.terminate() }
}

/** A glb loaded into the scene under one node, as it is (no glTF axis conversion: its frame is the ground's). */
async function load(scene: Scene, glb: Uint8Array): Promise<TransformNode> {
  const [{ LoadAssetContainerAsync }] = await Promise.all([
    import('@babylonjs/core/Loading/sceneLoader.js'),
    import('@babylonjs/loaders/glTF/2.0/glTFLoader.js'),
    import('@babylonjs/loaders/glTF/glTFFileLoader.js'),
    import('@babylonjs/loaders/glTF/2.0/Extensions/ExtrasAsMetadata.js'), // the materials' extras: the band
  ])
  // Colours as the 2D ground's: the texture's bytes as they are (no sRGB decoding), lit in the same space.
  const container = await LoadAssetContainerAsync(glb, scene, { pluginExtension: '.glb', pluginOptions: { gltf: { useSRGBBuffers: false } } })
  container.addAllToScene()
  const node = new TransformNode('layer3d part', scene)
  for (const root of container.rootNodes) {
    Object.assign(root, { rotationQuaternion: null, scaling: new Vector3(1, 1, 1), position: Vector3.Zero(), rotation: Vector3.Zero() })
    root.parent = node
  }
  // The band and the profile, from the first material that has them (glTF extras).
  const extras = container.materials.map((m) => (m.metadata as { gltf?: { extras?: Extras } } | null)?.gltf?.extras ?? {})
  node.metadata = { band: extras.find((e) => e.band)?.band, profile: extras.find((e) => e.profile)?.profile } satisfies Extras
  return node
}

/** A mesh's glTF material as the flat material: its colour and texture kept (a part's pattern may replace them). */
function flat(mesh: AbstractMesh, look: Extras): Layer3dPlugin {
  const from = mesh.material as { albedoTexture?: BaseTexture | null; albedoColor?: Color3 } | null
  const material = new StandardMaterial(`layer3d ${mesh.name}`, mesh.getScene())
  Object.assign(material, { backFaceCulling: false, disableLighting: true, diffuseColor: from?.albedoColor ?? Color3.White() })
  if (from?.albedoTexture) material.diffuseTexture = Object.assign(from.albedoTexture, { gammaSpace: true }) // its colours as they are
  const plugin = new Layer3dPlugin(material)
  if (look.band) plugin.band = look.band
  mesh.material?.dispose(false, false)
  mesh.material = material
  Object.assign(mesh, { isPickable: false, alwaysSelectAsActiveMesh: true })
  return plugin
}

function side(part: Part, mesh: AbstractMesh): Side {
  const { minimum, maximum } = mesh.getBoundingInfo().boundingBox
  return sideOf(part, minimum.z, maximum.z)
}

/** A seed from a map's name, for a script of a map without a generated solid. */
const hashName = (name: string) => [...name].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 0x01000193), 0x811c9dc5) >>> 0
