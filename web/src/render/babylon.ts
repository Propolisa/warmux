// The world as a Babylon scene (backend.ts), on WebGPU or WebGL2 alike: what
// scene.ts draws becomes meshes at their layer's depth (layers.ts) under an
// perspective camera, their materials the shaders of shaders.ts, a frame
// rendered by a frame graph of tasks, where Babylon's own effects can go
// between them (?debug=glow puts a glow layer there):
//   shapes  the generated ground's shapes, into the ground's layer (a texture),
//           ordered by depth (backend.ts DEPTHS)
//   back    the scene behind and at the ground (skies, wind, ground): opaque
//           meshes first, writing depth, then the rest in order (`alphaIndex`),
//           testing it
//   front   the scene in front of it (objects, labels, water), alike, its depth
//           cleared first if the ground has 3D parts: over them too (but for
//           those wholly in front of the play plane: drawn here, hiding what
//           is behind them; layer3d/)
//   xray    a map's scene script's meshes in front of the play plane, drawn
//           with the ground (back) and again here, over all, faint: their
//           nearest faces only, its depth cleared first (layer3d/ `xray`)
//   [glow]
//   screen  the interface, over it all
// A draw is a pooled mesh, the n-th of its kind this frame; its instances are
// uploaded again only if they changed (what stays still, the sky, the ground,
// costs nothing but its transform).
import { Engine } from '@babylonjs/core/Engines/engine.js'
import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine.js'
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js'
import '@babylonjs/core/Engines/Extensions/engine.multiRender.js'
import '@babylonjs/core/Engines/WebGPU/Extensions/engine.multiRender.js'
import { Constants } from '@babylonjs/core/Engines/constants.js'
import { Scene } from '@babylonjs/core/scene.js'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js'
import { Camera } from '@babylonjs/core/Cameras/camera.js'
import { Viewport } from '@babylonjs/core/Maths/math.viewport.js'
import { Matrix, Vector2, Vector3, Vector4 } from '@babylonjs/core/Maths/math.vector.js'
import { Color4 } from '@babylonjs/core/Maths/math.color.js'
import { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { Geometry } from '@babylonjs/core/Meshes/geometry.js'
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js'
import { Buffer } from '@babylonjs/core/Buffers/buffer.js'
import '@babylonjs/core/Meshes/thinInstanceMesh.js'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js'
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js'
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js'
import { ThinTexture } from '@babylonjs/core/Materials/Textures/thinTexture.js'
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js'
import { FrameGraph } from '@babylonjs/core/FrameGraph/frameGraph.js'
import { FrameGraphObjectRendererTask } from '@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js'
import { FrameGraphClearTextureTask } from '@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js'
import { backbufferColorTextureHandle, backbufferDepthStencilTextureHandle, type FrameGraphTextureHandle } from '@babylonjs/core/FrameGraph/frameGraphTypes.js'
import { MESH_FLOATS, QUAD_FLOATS, type Backend, type Mesh as ArtMesh, type Placement, type Polygons, type Texture } from './backend'
import { RAMP, VERTEX_FLOATS, type MeshData, type Run } from './art'
import { PROGRAMS, type ProgramName } from './shaders'
import type { Layer3d, Layer3dModule } from './layer3d'

type BTexture = Texture & { raw: RawTexture }
type BArt = ArtMesh & { make: () => Mesh; vertices: number; ramps: RawTexture; rows: number; pictures: RawTexture | null }
/** A pooled draw: its mesh, what it last drew (to upload only what changed), its uniforms and textures (bound with it). */
type Slot = { mesh: Mesh; program: ProgramName; data: Float32Array | null; drawn: number; key: unknown; placed: number[]; uniforms: Map<string, Vector2 | Vector4 | number>; textures: Map<string, BaseTexture> }

/** World units (view pixels) from the scene's back (depth 1) to its middle. */
export const DEPTH = 1024
/**
 * The eye's distance from the play plane, in the view's diagonals, over the
 * view's centre: a modest perspective, the map's 3D parts showing their sides
 * as the view pans. Each layer is scaled about the eye as far as its depth
 * (`seenAt`), so that its plane is seen exactly as an orthographic camera saw
 * it (parallax, sizes and input as they were): only what has depth in it shows
 * the perspective.
 */
const EYE = 0.75

const ATTRIBUTES: Record<ProgramName, string[]> = { image: ['position'], ground: ['position'], paint: ['position', 'paint', 'paintU', 'paintV', 'focal'], flat: ['position', 'color'] }
const SAMPLERS: Record<ProgramName, string[]> = { image: ['image'], ground: ['image', 'mask', 'layer'], paint: ['ramps', 'picture'], flat: [] }
const UNIFORMS: Record<ProgramName, string[]> = {
  image: ['size'], ground: ['size', 'layerAt', 'layered'], paint: ['rows', 'pictureSize'], flat: [],
}

/**
 * The backend, with WebGPU (if `webgpu` and it has it) or WebGL2; null with neither. `debug`: 'glow' adds a glow layer.
 * `module`: the engine's, for the map's 3D parts (layer3d/, loaded when a map has some).
 */
export async function createBabylon(canvas: HTMLCanvasElement, { antialias = false, webgpu = false, debug = '', module = null as Layer3dModule | null } = {}): Promise<(Backend & { lost: Promise<void> }) | null> {
  let engine: AbstractEngine
  try {
    if (webgpu && (await WebGPUEngine.IsSupportedAsync)) {
      const gpu = new WebGPUEngine(canvas, { antialias, powerPreference: 'high-performance', enableAllFeatures: false })
      await gpu.initAsync()
      engine = gpu
    } else {
      if (!canvas.getContext('webgl2', { alpha: false })) return null // (the same context Engine takes)
      const gl = new Engine(canvas, antialias, { alpha: false, depth: true, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance', audioEngine: false } as never)
      // (the frame graph's clear names the canvas's colour buffer as a texture's: WebGL2 wants BACK)
      const bind = gl.bindAttachments.bind(gl), context = gl._gl as WebGL2RenderingContext
      gl.bindAttachments = (a) => bind(gl._currentRenderTarget ? a : a.map((x) => (x === context.COLOR_ATTACHMENT0 ? context.BACK : x)))
      // (WebGL clears the depth only while it may be written: the frame
      // graph's clears come after draws that may not write it, and the depth
      // of earlier frames was left to hide sprites and the ground's shapes)
      const clear = gl.clear.bind(gl)
      gl.clear = (color, backBuffer, depth, ...rest) => { if (depth) gl.setDepthWrite(true); clear(color, backBuffer, depth, ...rest) }
      engine = gl
    }
  } catch (err) {
    console.warn('[warmux] no', webgpu ? 'WebGPU' : 'WebGL2', err)
    return null
  }
  return world(engine, antialias, debug, module)
}

async function world(engine: AbstractEngine, antialias: boolean, debug: string, module: Layer3dModule | null) {
  const canvas = engine.getRenderingCanvas()!
  const language = engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL
  const programs = engine.isWebGPU ? PROGRAMS.wgsl : PROGRAMS.glsl
  const scene = new Scene(engine)
  Object.assign(scene, { autoClear: false, autoClearDepthAndStencil: false, skipPointerMovePicking: true, skipFrustumClipping: true, blockMaterialDirtyMechanism: true })
  scene.detachControl?.()
  // View pixels, y down; the layers' depths DEPTH pixels apart from back to
  // front (room for 3D in a layer), the cameras looking at +z from in front:
  // the view's in perspective (its eye placed each frame: `begin`), the
  // layer's orthographic (the view and its margin, as last drawn).
  const camera = new FreeCamera('view', new Vector3(), scene)
  const layerCamera = Object.assign(new FreeCamera('layer', new Vector3(0, 0, -2 * DEPTH), scene), { mode: Camera.ORTHOGRAPHIC_CAMERA, minZ: DEPTH / 2, maxZ: 3.5 * DEPTH })
  // (looking along +z unrotated: z alone makes depth, exactly, as the shapes' equal test needs)
  // A layer's transform at z, so the eye sees its plane where an orthographic camera saw it: scaled about the eye.
  let eye = 1 // (its distance from the play plane)
  const seenAt = (m: ArrayLike<number>, z: number) => {
    const s = 1 + z / eye, [cx, cy] = [seen.view[0] / 2, seen.view[1] / 2]
    return [s * m[0], s * m[1], s * m[2], s * m[3], cx + s * (m[4] - cx), cy + s * (m[5] - cy)]
  }

  const texture = (pixels: Uint8Array, width: number, height: number, mipmaps = false) => {
    const raw = new RawTexture(pixels, width, height, Constants.TEXTUREFORMAT_RGBA, scene, mipmaps, false,
      mipmaps ? Constants.TEXTURE_TRILINEAR_SAMPLINGMODE : Constants.TEXTURE_BILINEAR_SAMPLINGMODE)
    raw.wrapU = raw.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE
    return raw
  }
  const none = texture(new Uint8Array(4), 1, 1)

  const materialFor = (program: ProgramName) => {
    const { vertex, fragment } = programs[program]
    const m = new ShaderMaterial(program, scene, { vertexSource: vertex, fragmentSource: fragment }, {
      attributes: ATTRIBUTES[program],
      uniforms: ['world', 'viewProjection', 'tint', 'fog', ...UNIFORMS[program]], samplers: SAMPLERS[program],
      shaderLanguage: language, needAlphaBlending: true,
    })
    m.backFaceCulling = false
    m.checkReadyOnlyOnce = true // (its shader, compiled once ready)
    m.alphaMode = Constants.ALPHA_PREMULTIPLIED
    for (const name of SAMPLERS[program]) m.setTexture(name, none)
    // each mesh's own values, as it is drawn (the material's: bound once a pass)
    m.onBindObservable.add((mesh) => {
      const s = mesh.metadata as Slot, effect = m.getEffect()!
      for (const [name, t] of s.textures) effect.setTexture(name, t)
      for (const [name, v] of s.uniforms) {
        if (typeof v === 'number') effect.setFloat(name, v)
        else if (v instanceof Vector2) effect.setVector2(name, v)
        else effect.setVector4(name, v)
      }
    })
    return m
  }
  // One material per program and way of drawing (blending, depth): shared by the meshes drawn that way.
  const materials = new Map<string, ShaderMaterial>()
  const material = (program: ProgramName, opaque: boolean, shapes: Placement['shapes']) => {
    const key = `${program} ${opaque} ${shapes ?? ''}`
    let m = materials.get(key)
    if (!m) {
      materials.set(key, (m = materialFor(program)))
      m.needAlphaBlending = () => !opaque
      m.depthFunction = shapes === 'equal' ? Constants.EQUAL : Constants.LEQUAL
      m.disableDepthWrite = !!shapes && shapes !== 'write'
    }
    return m
  }
  // The meshes' shapes: a unit quad (scaled per instance), and the art's (by mesh).
  const unit = new VertexData()
  Object.assign(unit, { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], indices: [0, 1, 2, 0, 2, 3] })

  const pools = new Map<unknown, Slot[]>() // by kind: a program's quads, an art mesh's run, a polygon's triangles
  const used = new Map<unknown, number>(), lastUsed = new Map<unknown, number>()
  let frames = 0
  let lists = { shapes: [] as Mesh[], back: [] as Mesh[], front: [] as Mesh[], xray: [] as Mesh[], screen: [] as Mesh[] }
  // The n-th slot of a kind this frame, placed. What changes nothing is not set
  // again (Babylon would mark the mesh dirty, compute its bounds again).
  const slot = (kind: unknown, make: () => Mesh, program: ProgramName, p: Placement) => {
    const pool = pools.get(kind) ?? pools.set(kind, []).get(kind)!
    const n = used.get(kind) ?? 0
    used.set(kind, n + 1)
    lastUsed.set(kind, frames)
    let s = pool[n]
    if (!s) {
      const mesh = make()
      Object.assign(mesh, { alwaysSelectAsActiveMesh: true, isPickable: false, doNotSyncBoundingInfo: true })
      s = { mesh, program, data: null, drawn: 0, key: null, placed: [], uniforms: new Map(), textures: new Map() }
      mesh.metadata = s
      pool.push(s)
    }
    const { mesh } = s
    mesh.setEnabled(true)
    const m = material(program, p.opaque, p.shapes)
    if (mesh.material !== m) mesh.material = m
    const z = (p.screen ? 0 : 2 * p.depth - 1) * DEPTH // the back at DEPTH, the front at -DEPTH
    const placed = [...p.m, z, ...seen.view] // (the eye's place, by the view)
    if (!equal(placed, s.placed, 9)) {
      s.placed = placed
      const [a, b, c, d, x, y] = p.shapes ? p.m : seenAt(p.m, z) // (the shapes: by the layer's orthographic camera)
      mesh.freezeWorldMatrix(Matrix.FromValues(a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, x, y, z, 1))
    }
    mesh.alphaIndex = p.order
    uniform(s, 'tint', p.look.tint)
    uniform(s, 'fog', p.look.fog)
    lists[p.shapes ? 'shapes' : p.screen ? 'screen' : p.front ? 'front' : 'back'].push(mesh)
    return s
  }
  // A vector uniform of the slot (2 or 4 numbers): changed in place.
  const uniform = (s: Slot, name: string, a: ArrayLike<number>) => {
    let v = s.uniforms.get(name) as Vector2 | Vector4 | undefined
    if (!v) s.uniforms.set(name, (v = a.length === 2 ? new Vector2() : new Vector4()))
    if (v instanceof Vector2) v.set(a[0], a[1])
    else v.set(a[0], a[1], a[2], a[3])
  }
  // Instances: uploaded again only when they differ from what the slot last drew.
  const instances = (s: Slot, data: Float32Array, count: number) => {
    const n = count * QUAD_FLOATS // (as many as MESH_FLOATS: either is an instance matrix)
    if (s.data && s.data.length >= n && s.mesh.thinInstanceCount === count && equal(s.data, data, n)) return
    s.drawn++
    if (!s.data || s.data.length < n) {
      s.data = new Float32Array(Math.max(n, 64))
      s.data.set(data.subarray(0, n))
      s.mesh.thinInstanceSetBuffer('matrix', s.data, QUAD_FLOATS, false)
      s.mesh.thinInstanceCount = count
    } else {
      s.data.set(data.subarray(0, n))
      s.mesh.thinInstanceCount = count // (first: Babylon uploads as many instances as the count)
      s.mesh.thinInstanceBufferUpdated('matrix')
    }
  }
  // A motif's run: each instance through each of its uses (motif → image px), in that order.
  let composed = new Float32Array(0)
  const placedUses = (data: Float32Array, count: number, run: Run): [Float32Array, number] => {
    const u = run.uses!, n = count * (u.length / 6)
    if (composed.length < n * MESH_FLOATS) composed = new Float32Array(n * MESH_FLOATS)
    for (let i = 0, o = 0; i < count; i++) {
      const p = data.subarray(i * MESH_FLOATS, (i + 1) * MESH_FLOATS)
      for (let k = 0; k < u.length; k += 6, o += MESH_FLOATS) {
        composed.set(p, o)
        composed[o] = p[0] * u[k] + p[2] * u[k + 1]; composed[o + 1] = p[1] * u[k] + p[3] * u[k + 1]
        composed[o + 2] = p[0] * u[k + 2] + p[2] * u[k + 3]; composed[o + 3] = p[1] * u[k + 2] + p[3] * u[k + 3]
        composed[o + 4] = p[0] * u[k + 4] + p[2] * u[k + 5] + p[4]; composed[o + 5] = p[1] * u[k + 4] + p[3] * u[k + 5] + p[5]
      }
    }
    return [composed, n]
  }
  const quadMesh = () => { const m = new Mesh('quads', scene); unit.applyToMesh(m, true); return m }

  // The frame graph: the shapes' layer (a texture), then the scene and the screen
  // into the canvas (multisampled by its context, with `antialias`).
  const samples = antialias ? 4 : 1
  const target = (graph: FrameGraph, name: string, depth: boolean, [width, height] = [100, 100], handle?: FrameGraphTextureHandle) => graph.textureManager.createRenderTargetTexture(name, {
    size: { width, height }, sizeIsPercentage: !handle,
    options: { createMipMaps: false, samples, types: [depth ? Constants.TEXTURETYPE_UNSIGNED_INT_24_8 : Constants.TEXTURETYPE_UNSIGNED_BYTE],
      formats: [depth ? Constants.TEXTUREFORMAT_DEPTH24_STENCIL8 : Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [name] },
  }, handle)
  const graph = new FrameGraph(scene)
  graph.optimizeTextureAllocation = false // (the layer is kept from frame to frame: not shared)
  const clearTask = (name: string, color: FrameGraphTextureHandle, depth: FrameGraphTextureHandle, background: Color4 | null) => {
    const t = new FrameGraphClearTextureTask(name, graph)
    Object.assign(t, { targetTexture: color, depthTexture: depth, color: background ?? new Color4(), clearColor: !!background, clearDepth: true, clearStencil: !!background })
    graph.addTask(t)
    return t
  }
  const renderTask = (name: string, into: { outputTexture: FrameGraphTextureHandle; outputDepthTexture: FrameGraphTextureHandle }, depthTest: boolean, view = camera) => {
    const t = new FrameGraphObjectRendererTask(name, graph, scene)
    Object.assign(t, { targetTexture: into.outputTexture, depthTexture: into.outputDepthTexture, camera: view, depthTest, depthWrite: depthTest,
      objectList: { meshes: [], particleSystems: [] } })
    graph.addTask(t)
    return t
  }
  const layerTargets = [target(graph, 'layer', false), target(graph, 'layer depth', true)] as const
  const clearLayer = clearTask('clear layer', ...layerTargets, new Color4(0, 0, 0, 0))
  const shapes = renderTask('shapes', clearLayer, true, layerCamera)
  const back = renderTask('back', clearTask('clear', backbufferColorTextureHandle, backbufferDepthStencilTextureHandle, new Color4(0, 0, 0, 1)), true)
  back.dependencies = new Set([shapes.outputTexture]) // the ground samples the shapes' layer
  const clearDepth = clearTask('clear depth', back.outputTexture, back.outputDepthTexture, null)
  const front = renderTask('front', clearDepth, true)
  const clearXray = clearTask('clear xray depth', front.outputTexture, front.outputDepthTexture, null)
  const xray = renderTask('xray', clearXray, true)
  // ?debug=glow: Babylon's glow layer over the scene (its meshes glowing in their own colours)
  let glowing: ((meshes: Mesh[]) => void) | null = null, beforeScreen = xray.outputTexture
  if (debug === 'glow') {
    const { FrameGraphGlowLayerTask } = await import('@babylonjs/core/FrameGraph/Tasks/Layers/glowLayerTask.js')
    const glow = new FrameGraphGlowLayerTask('glow', graph, scene, { mainTextureRatio: 0.5, blurKernelSize: 32 })
    Object.assign(glow, { targetTexture: xray.outputTexture, objectRendererTask: front })
    glow.layer.intensity = 0.8
    graph.addTask(glow)
    const meshes = new Set<Mesh>()
    glowing = (list) => list.forEach((m) => meshes.has(m) || (meshes.add(m), glow.layer.referenceMeshToUseItsOwnMaterial(m)))
    beforeScreen = glow.outputTexture
  }
  const screen = renderTask('screen', { outputTexture: beforeScreen, outputDepthTexture: xray.outputDepthTexture }, false)
  scene.frameGraph = graph
  // The layer, as the ground's material samples it (again after each build):
  // the view and a margin around it (MARGIN of the canvas), so that a small pan
  // or a shake moves it (where the ground samples it: `layerAt`, device pixels
  // to add and its size) rather than draws it again.
  const MARGIN = 1 / 16
  const layer = new ThinTexture(null), layerAt = new Vector4()
  let size = [engine.getRenderWidth(), engine.getRenderHeight()], building: Promise<void> | null = null, margin = [0, 0]
  let drawnLayer: number[] = [] // what the layer holds: its draws' meshes, instances, placements (but where the first is), textures and looks
  let drawnAt = [0, 0], lastAt = [0, 0] // where its first draw was when drawn, and last frame
  const build = async () => {
    graph.textureManager.resetBackBufferTextures() // (the canvas's size, now)
    margin = size.map((n) => Math.round(n * MARGIN))
    const extent: [number, number] = [size[0] + 2 * margin[0], size[1] + 2 * margin[1]]
    layerTargets.forEach((handle, k) => target(graph, k ? 'layer depth' : 'layer', !!k, extent, handle))
    await graph.buildAsync()
    layer._texture = graph.textureManager.getTextureFromHandle(shapes.outputTexture)
    drawnLayer = [] // (a new target: drawn again)
  }
  await build()

  // The map's 3D parts: the layer3d module loaded with the first map that has
  // some; the ground's, drawn over its 2D ground once made (behind the play
  // plane and on it with the ground, in front of it with the objects).
  let parts: Layer3d | null = null, loading: Promise<Layer3d> | null = null, serial = NaN, drawn3d = false
  back.objectRenderer.onBeforeRenderObservable.add(() => parts?.xray(false))
  xray.objectRenderer.onBeforeRenderObservable.add(() => parts?.xray(true))
  const start = () => (loading ??= import('./layer3d').then(async (m) => (parts = await m.createLayer3d(scene, module!, { quality: antialias ? 'high' : 'medium' }))))
  // Made as soon as the engine has written its ground's shapes, while its game loads (not once it is drawn): the loading
  // waits for them (Module.layer3dReady, engine/session.ts), so nothing of them is made as the game plays.
  let early: object | null = null, ready = Promise.resolve()
  const prepare = module && setInterval(() => {
    const at = module.ground3d
    if (!at || at === early) return
    let file: Uint8Array
    try { file = module.FS.readFile(at.shapes) } catch { return } // (not yet)
    early = at
    const size = new DataView(file.buffer, file.byteOffset)
    ready = start().then((p) => p.load(size.getUint32(0, true), size.getUint32(4, true)))
  }, 50)
  if (module) module.layer3dReady = () => (module.ground3d && module.ground3d === early ? ready : Promise.resolve())
  const layer3d = module && {
    ground(ground: number, width: number, height: number, x: number, y: number) {
      if (ground === serial) return // (sent again: the same ground)
      serial = ground
      if (!module.ground3d) return parts?.clear()
      void start().then((p) => serial === ground && p.ground(width, height, x, y))
    },
    dig(x: number, y: number, radius: number, border: number) {
      void loading?.then((p) => p.dig(x, y, radius, border)) // (in order: after its ground)
    },
    merged(x: number, y: number, width: number, height: number) {
      void loading?.then((p) => p.merged(x, y, width, height))
    },
    water(y: number) { parts?.water(y) },
    draw(m: number[], depth: number) {
      if (!parts?.meshes.plane.length) return false
      const z = (2 * depth - 1) * DEPTH
      parts.place({ name: 'ground', m: seenAt(m, z) }, z)
      drawn3d = true
      lists.back.push(...(parts.meshes.behind as Mesh[]), ...(parts.meshes.plane as Mesh[]), ...(parts.meshes.xray as Mesh[]))
      lists.front.push(...(parts.meshes.front as Mesh[]))
      lists.xray.push(...(parts.meshes.xray as Mesh[]))
      return true
    },
  }

  let nextId = 1
  let seen = { view: [1, 1], pixels: [1, 1], at: [0, 0] } // the view (its units), its device pixels and where on the canvas
  const lost = new Promise<void>((resolve) => engine.onContextLostObservable.addOnce(() => resolve()))

  const backend: Backend & { lost: Promise<void> } = {
    lost,
    ...(layer3d ? { layer3d } : {}),
    maxTextureSize: engine.getCaps().maxTextureSize,
    texture(width, height) {
      return { width, height, raw: texture(new Uint8Array(width * height * 4), width, height), id: nextId++ } as BTexture
    },
    upload(t, x, y, width, height, pixels) {
      (engine as Engine).updateTextureData((t as BTexture).raw.getInternalTexture()!, pixels, x, y, width, height)
    },
    release(t) { (t as BTexture).raw.dispose() },
    begin(frame, zoom, scale) {
      if (building) return false
      if (canvas.width !== size[0] || canvas.height !== size[1]) {
        size = [canvas.width, canvas.height] // (as index.ts sized it: device pixels)
        engine.setSize(size[0], size[1])
        building = build().finally(() => (building = null))
        return false
      }
      const [w, h] = [Math.round(frame[0] * zoom), Math.round(frame[1] * zoom)]
      seen = { view: [frame[0] / scale, frame[1] / scale], pixels: [w, h], at: [Math.floor((size[0] - w) / 2), Math.floor((size[1] - h) / 2)] }
      // The eye over the view's centre, the plane z = 0 filling the view (y down: flipped); what is seen
      // from halfway to it (the 3D parts in front of the play plane) to past the back (the skies)
      const [width, height] = seen.view
      eye = EYE * Math.hypot(width, height)
      camera.position.set(width / 2, height / 2, -eye)
      camera.freezeProjectionMatrix(Matrix.Scaling(1, -1, 1).multiply(Matrix.PerspectiveFovLH(2 * Math.atan(height / 2 / eye), width / height,
        eye / 2, eye + 1.5 * DEPTH, engine.isNDCHalfZRange)))
      camera.viewport = new Viewport(seen.at[0] / size[0], seen.at[1] / size[1], w / size[0], h / size[1])
      used.clear()
      drawn3d = false
      for (const k of Object.keys(lists) as (keyof typeof lists)[]) lists[k] = [] // (fresh: Babylon watches the arrays it renders)
      return true
    },
    draw(p, t, data, count) {
      const s = slot('image', quadMesh, 'image', p)
      s.textures.set('image', (t as BTexture).raw)
      uniform(s, 'size', [t.width, t.height])
      instances(s, data, count)
    },
    drawGround(p, t, mask, quad, layered) {
      const s = slot('ground', quadMesh, 'ground', p)
      s.textures.set('image', (t as BTexture).raw)
      s.textures.set('mask', (mask as BTexture).raw)
      s.textures.set('layer', (layered ? layer : none) as unknown as BaseTexture)
      uniform(s, 'size', [t.width, t.height])
      s.uniforms.set('layerAt', layerAt)
      s.uniforms.set('layered', layered ? 1 : 0)
      instances(s, quad, 1)
    },
    mesh(data) { return art(scene, data, texture) },
    drawMesh(p, mesh, frame, data, count) {
      const art = mesh as BArt
      // its frame's runs, each a slot of the art's mesh (an index range)
      art.frames[frame].runs.forEach((run, k) => {
        const s = slot(run, () => {
          const m = art.make()
          m.subMeshes = []
          new SubMesh(0, 0, art.vertices, run.first, run.count, m, undefined, false)
          return m
        }, 'paint', { ...p, order: p.order + k / 1024 })
        const picture = art.pictures
        if (!s.key) {
          s.key = run
          s.textures.set('ramps', art.ramps)
          s.textures.set('picture', picture ?? none)
        }
        uniform(s, 'rows', [RAMP, art.rows])
        uniform(s, 'pictureSize', [picture?.getSize().width ?? 1, picture?.getSize().height ?? 1])
        if (run.uses) instances(s, ...placedUses(data, count, run))
        else instances(s, data, count)
      })
    },
    polygons(corners, colors) {
      const mesh = new Mesh('polygons', scene), data = new VertexData(), n = corners.length / 3
      Object.assign(data, { positions: corners, colors, indices: Uint32Array.from({ length: n }, (_, k) => k) })
      data.applyToMesh(mesh, false)
      mesh.setEnabled(false)
      return Object.assign(mesh, { corners: n })
    },
    drawPolygons(p, polygons) {
      slot(polygons, () => polygons as Mesh & Polygons, 'flat', p) // (drawn once a frame)
    },
    end() {
      // what was not drawn this frame, off
      for (const [kind, pool] of pools) {
        for (let n = used.get(kind) ?? 0; n < pool.length; n++) pool[n].mesh.setEnabled(false)
        // a polygon's or an art run's, long out of view (or gone): away
        if (typeof kind !== 'string' && frames - lastUsed.get(kind)! > 600) {
          for (const s of pool) s.mesh.dispose()
          pools.delete(kind)
        }
      }
      frames++
      // The tasks' lists, evaluated every frame. (Not Babylon's frozen active
      // meshes: frozen frames drew every mesh twice, and a freeze, applied
      // once the meshes are ready, can hold the lists of an earlier frame.)
      // The 3D layer's particles (its plants' fire and smoke) with what is behind.
      const tasks = { shapes, back, front, xray, screen }
      for (const k of Object.keys(tasks) as (keyof typeof tasks)[]) tasks[k].objectList = { meshes: lists[k], particleSystems: k === 'back' ? scene.particleSystems : [] }
      // The ground's layer drawn only when what it holds changed, or it moved
      // (panned: where its first draw is) past its margin or, still, by part
      // of a pixel; else kept, moved (to the nearest pixel)
      const first = (lists.shapes[0]?.metadata as Slot | undefined)?.placed ?? [], at = [first[4] ?? 0, first[5] ?? 0]
      const layered = [...seen.view, ...seen.pixels, ...lists.shapes.flatMap((m) => {
        const s = m.metadata as Slot, [a, b, c, d, x, y, z] = s.placed
        return [m.uniqueId, s.drawn, m.alphaIndex, a, b, c, d, x - at[0], y - at[1], z, ...[...s.textures.values()].map((t) => t.uniqueId),
          ...[...s.uniforms.values()].flatMap((v) => (typeof v === 'number' ? [v] : v.asArray()))]
      })]
      const k = [seen.pixels[0] / seen.view[0], seen.pixels[1] / seen.view[1]] // device pixels a view unit
      const moved = [(at[0] - drawnAt[0]) * k[0], (at[1] - drawnAt[1]) * k[1]]
      const still = at[0] === lastAt[0] && at[1] === lastAt[1]
      const kept = layered.length === drawnLayer.length && layered.every((v, n) => v === drawnLayer[n]) &&
        moved.every((d, n) => Math.abs(d) <= margin[n] && !(still && d !== Math.round(d)))
      clearLayer.disabled = shapes.disabled = !lists.shapes.length || kept
      if (!kept) {
        drawnLayer = layered
        drawnAt = at
        moved.fill(0)
        const [mx, my] = [margin[0] / k[0], margin[1] / k[1]], extent = [size[0] + 2 * margin[0], size[1] + 2 * margin[1]]
        Object.assign(layerCamera, { orthoLeft: -mx, orthoRight: seen.view[0] + mx, orthoTop: -my, orthoBottom: seen.view[1] + my })
        layerCamera.viewport = new Viewport(seen.at[0] / extent[0], seen.at[1] / extent[1], (seen.pixels[0] + 2 * margin[0]) / extent[0], (seen.pixels[1] + 2 * margin[1]) / extent[1])
        layerAt.z = extent[0]; layerAt.w = extent[1]
      }
      lastAt = at
      // (the canvas's pixel, its layer's: by as many, less the move; y up in WebGL's, down in WebGPU's)
      layerAt.x = margin[0] - Math.round(moved[0])
      layerAt.y = margin[1] + (engine.isWebGPU ? -1 : 1) * Math.round(moved[1])
      clearDepth.disabled = !drawn3d // (without 3D parts, all that is in front is nearer than all behind)
      clearXray.disabled = xray.disabled = !lists.xray.length
      glowing?.(lists.front)
      scene.render()
    },
    dispose() {
      if (prepare) clearInterval(prepare)
      if (module?.layer3dReady) delete module.layer3dReady
      parts?.dispose(); engine.dispose()
    },
  }
  return backend
}

// The art's mesh: its vertices (positions, paints) and triangles, on the GPU
// once; drawn by meshes of their own (each its own instances: Babylon keeps
// them in the mesh's geometry) sharing them, each a run of a frame.
function art(scene: Scene, data: MeshData, texture: (pixels: Uint8Array, width: number, height: number, mipmaps?: boolean) => RawTexture): BArt {
  const engine = scene.getEngine(), v = data.vertices, n = v.length / VERTEX_FLOATS
  const positions = new Float32Array(n * 3)
  for (let k = 0; k < n; k++) positions.set([v[k * VERTEX_FLOATS], v[k * VERTEX_FLOATS + 1], 0], 3 * k)
  const paints = new Buffer(engine, v, false, VERTEX_FLOATS)
  const buffers = [new Buffer(engine, positions, false, 3).createVertexBuffer('position', 0, 3),
    ...([['paint', 2, 4], ['paintU', 6, 3], ['paintV', 9, 3], ['focal', 12, 3]] as const).map(([kind, offset, size]) => paints.createVertexBuffer(kind, offset, size))]
  const indices = engine.createIndexBuffer(data.indices)
  return {
    frames: data.frames, rows: data.paints,
    make() {
      const mesh = new Mesh('art', scene)
      new Geometry(Geometry.RandomId(), scene, undefined, false, mesh)
      for (const b of buffers) mesh.geometry!.setVerticesBuffer(b, n, false)
      // (a geometry disposed releases its index buffer: each holds a reference,
      // else a run's mesh gone, long out of view, deleted the art's for all)
      indices.references++
      mesh.geometry!.setIndexBuffer(indices, n, data.indices.length, true)
      return mesh
    },
    vertices: n,
    ramps: texture(data.paints ? data.ramps : new Uint8Array(RAMP * 4), RAMP, Math.max(1, data.paints)),
    pictures: data.pictures && texture(data.pictures.pixels, data.pictures.width, data.pictures.height, true),
  }
}

function equal(a: ArrayLike<number>, b: ArrayLike<number>, n: number) {
  for (let k = 0; k < n; k++) if (a[k] !== b[k]) return false
  return true
}
