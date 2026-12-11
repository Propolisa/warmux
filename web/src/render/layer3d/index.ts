// A map's 3D parts in the world renderer's Babylon scene (docs/ARCHITECTURE.md
// "3D layers"): loaded lazily by the renderer when the engine says the map
// has some (Module.ground3d, engine/src/web/ground3d.cpp). Each part's model
// is a glb (the map's file, or its generator's, made from the shapes the
// engine drew) loaded by Babylon's glTF loader (loaded with it, glTF only),
// in the ground's pixels (x right, y down, z away from the viewer, as the
// renderer's world), drawn with the toon material of material.ts under
// lights of its own.
import type { Scene } from '@babylonjs/core/scene.js'
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { Color3 } from '@babylonjs/core/Maths/math.color.js'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js'
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js'
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js'
import { Constants } from '@babylonjs/core/Engines/constants.js'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js'
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js'
import type { Mask } from './contour'
import { readLook, readParts, sideOf, type Part, type Side } from './contract'
import { DigField } from './digs'
import { Layer3dPlugin, type Band } from './material'
import { generate } from './generators'

/** What the layer needs of the engine's Module. */
export type Layer3dModule = {
  ground3d?: { dir: string; shapes: string } | null
  FS: { readFile(path: string, options?: { encoding: 'utf8' }): Uint8Array & string }
}

/** A renderer's layer, as layers.ts has it: its name and its pixels' map to view pixels (a b c d tx ty). */
export type PlacedLayer = { name: string; m: ArrayLike<number> }

export type Layer3d = {
  /** A new ground, `width` × `height`, its pixel (0, 0) at (x, y) in its layer: the map's parts are made (async). */
  ground(width: number, height: number, x: number, y: number): void
  /** A circle dug (GROUND_DIG: ground pixels): cut through z. */
  dig(x: number, y: number, radius: number, border: number): void
  /** Where `layer` is this frame, its depth in the world at `worldZ`: its parts follow it. */
  place(layer: PlacedLayer, worldZ: number): void
  /** The parts' meshes: behind the play plane, across it (drawn with the ground) and in front (with the objects). */
  readonly meshes: { behind: AbstractMesh[]; plane: AbstractMesh[]; front: AbstractMesh[] }
  /** No parts (the map has none). */
  clear(): void
  dispose(): void
}

/** The thing a part's model is placed by: its layer, its offset in it. */
type Placed = { part: Part; node: TransformNode }

export async function createLayer3d(scene: Scene, module: Layer3dModule): Promise<Layer3d> {
  const meshes = { behind: [] as AbstractMesh[], plane: [] as AbstractMesh[], front: [] as AbstractMesh[] }
  // Light from the top left, in front, and the sky's from above, native lights on these meshes only:
  // what faces the viewer is lit full (the 2D ground's colours), its sides lighter above and darker below.
  const sun = new DirectionalLight('layer3d sun', new Vector3(0.45, 0.75, 0.5), scene)
  const sky = new HemisphericLight('layer3d sky', new Vector3(0, -0.6, -1), scene)
  Object.assign(sun, { intensity: 0.45, specular: Color3.Black() })
  Object.assign(sky, { intensity: 0.85, groundColor: new Color3(0.6, 0.55, 0.55), specular: Color3.Black() })
  let placed: Placed[] = [], origin = [0, 0], serial = 0
  let digs: DigField | null = null, digTexture: RawTexture | null = null, dirty = false
  const plugins: Layer3dPlugin[] = []

  const light = () => {
    const all = [...meshes.behind, ...meshes.plane, ...meshes.front]
    sun.includedOnlyMeshes = all
    sky.includedOnlyMeshes = all
  }
  const clear = () => {
    serial++
    for (const p of placed) p.node.dispose(false, true)
    placed = []
    meshes.behind.length = meshes.plane.length = meshes.front.length = 0
    plugins.length = 0
    digTexture?.dispose()
    digs = digTexture = null
    light()
  }

  return {
    meshes,
    clear,
    ground(width, height, x, y) {
      clear()
      const at = module.ground3d
      if (!at) return
      origin = [x, y]
      digs = new DigField(width, height)
      digTexture = new RawTexture(digs.data, digs.width, digs.height, Constants.TEXTUREFORMAT_RG, scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE)
      digTexture.wrapU = digTexture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE
      const mine = serial
      void (async () => {
        const xml = module.FS.readFile(`${at.dir}config.xml`, { encoding: 'utf8' })
        for (const part of readParts(xml).filter((p) => p.kind === '3d')) {
          const glb = model(module, at, xml, part)
          const loaded = await load(scene, glb)
          if (mine !== serial) return loaded.dispose(false, true) // another ground came meanwhile
          const band = (loaded.metadata as { band?: Band } | null)?.band
          for (const mesh of loaded.getChildMeshes().filter((m) => m.getTotalVertices() > 0)) {
            const plugin = toon(mesh, band)
            plugin.digs = part.mask && digTexture ? { texture: digTexture as BaseTexture, width: digs!.width, height: digs!.height } : null
            plugins.push(plugin)
            meshes[side(part, mesh)].push(mesh)
          }
          placed.push({ part, node: loaded })
          light()
        }
      })().catch((err) => console.warn('[warmux] 3D layer:', err))
    },
    dig(x, y, radius, border) {
      if (!digs) return
      digs.dig(x, y, radius, border)
      dirty = true
    },
    place(layer, worldZ) {
      if (dirty && digs && digTexture) { digTexture.update(digs.data); dirty = false }
      const m = layer.m
      for (const { part, node } of placed) {
        if (part.layer !== layer.name) continue
        // The part's pixels to the layer's (its offset, and the ground's origin), then to the view.
        const [ox, oy] = part.layer === 'ground' ? [origin[0] + part.x, origin[1] + part.y] : [part.x, part.y]
        node.freezeWorldMatrix(Matrix.FromValues(m[0], m[1], 0, 0, m[2], m[3], 0, 0, 0, 0, 1, 0,
          m[0] * ox + m[2] * oy + m[4], m[1] * ox + m[3] * oy + m[5], worldZ, 1))
        for (const mesh of node.getChildMeshes()) mesh.computeWorldMatrix(true)
      }
    },
    dispose() {
      clear()
      sun.dispose()
      sky.dispose()
    },
  }
}

/** A part's glb: its file, or its generator's from the engine's shapes (or its mask image). */
function model(module: Layer3dModule, at: { dir: string; shapes: string }, xml: string, part: Part): Uint8Array {
  if (part.model && 'file' in part.model) return module.FS.readFile(`${at.dir}${part.model.file}`)
  const look = readLook(xml)
  const texture = look.texture ? module.FS.readFile(`${at.dir}${look.texture}`) : null
  const mask = part.mask === 'shapes' ? shapes(module.FS.readFile(at.shapes), look.alphaThreshold) : null
  if (!mask) throw new Error('a generated part needs the shapes (an image mask is for a file model)')
  return generate((part.model as { generator: 'island' | 'amoebas' }).generator, { mask, look, texture, depth: part.depth })
}

/** The engine's shapes file (u32 width, height, then alpha bytes) as a mask: alpha at least the map's threshold. */
export function shapes(file: Uint8Array, threshold: number): Mask {
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const width = dv.getUint32(0, true), height = dv.getUint32(4, true), data = new Uint8Array(width * height)
  for (let i = 0; i < data.length; i++) data[i] = file[8 + i] >= threshold ? 1 : 0
  return { width, height, data }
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
  // The band, from the first material that has one (glTF extras).
  const extras = container.materials.map((m) => (m.metadata as { gltf?: { extras?: { band?: Band } } } | null)?.gltf?.extras?.band).find(Boolean)
  node.metadata = { band: extras ?? null }
  return node
}

/** A mesh's glTF material as the toon material: its colour and texture kept. */
function toon(mesh: AbstractMesh, band: Band | undefined): Layer3dPlugin {
  const from = mesh.material as { albedoTexture?: BaseTexture | null; albedoColor?: Color3 } | null
  const material = new StandardMaterial(`layer3d ${mesh.name}`, mesh.getScene())
  Object.assign(material, { backFaceCulling: false, specularColor: Color3.Black(), diffuseColor: from?.albedoColor ?? Color3.White() })
  if (from?.albedoTexture) material.diffuseTexture = Object.assign(from.albedoTexture, { gammaSpace: true }) // drawn as the 2D ground's colours
  const plugin = new Layer3dPlugin(material)
  if (band) plugin.band = band
  mesh.material?.dispose(false, false)
  mesh.material = material
  Object.assign(mesh, { isPickable: false, alwaysSelectAsActiveMesh: true })
  return plugin
}

function side(part: Part, mesh: AbstractMesh): Side {
  const { minimum, maximum } = mesh.getBoundingInfo().boundingBox
  return sideOf(part, minimum.z, maximum.z)
}
