// The 3D parts' look, in the house's flat art style: a material plugin
// (Babylon's way to extend a material) on a StandardMaterial without its
// lighting; one pass. It draws
//  - a part's pattern (contract.ts: dots, pebbles), in 3D, so it wraps round
//    the solid's sides: organic blobs from jittered cells hashed with the
//    map's seed (never repeating, no grid), radii drifting in patches, some
//    cells empty, near blobs merging (a smooth minimum), the lookup warped;
//    else the model's own colour and texture;
//  - the border colour's band, flat as drawn in 2D, inside the border;
//  - light in three crisp bands from N·L of one fixed light (upper left, in
//    front, as the 2D art's), and a dark rim where the solid turns away (N·V,
//    V toward the eye from each pixel), every edge antialiased with fwidth.
//    A generated solid's N is its profile's, per pixel (how far inside the
//    border and which way, pillow.ts profileField's; the part's share of the
//    depth), smooth whatever the mesh, and so the band's edge; a file's
//    model's, its own normals;
//  - the holes dug (a cylinder through z per circle, digs.ts: discarded; a
//    skin in front of the plane also where it is seen over one) and
//    their rims darkened as in 2D; seen through a hole, the solid's inside as
//    a wall in the border's colour. Once a hole's crater is carved out of the
//    meshes (carve.ts), only the plane is cut there: its walls are lit by
//    their own normals (no rim: concave), darkened as dug earth deeper in,
//    outlined where they meet the solid's surface.
// A flat skin (index.ts, made with `top`) is its one colour and the rims
// only: cheap, as it is drawn over the plane.
// The code is material.glsl. The pattern costs 8 cells × (2 hashes, a length,
// a smooth minimum, 2 sines) ≈ 200 ALU ops a pixel, the rest ≈ 50; two
// texture fetches (the holes', the profile's).
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js'
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js'
import type { Material } from '@babylonjs/core/Materials/material.js'
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer.js'
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import type { Scene } from '@babylonjs/core/scene.js'
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js'
import type { SubMesh } from '@babylonjs/core/Meshes/subMesh.js'
import { CRATER, NEAR, PLANE, SCALE, STEPS } from './digs'
import SOURCE from './material.glsl?raw'
import { FIELD } from './pillow'
import type { Part, PatternKind } from './contract'

/** How near a hole the solid's inside can be seen (pixels): elsewhere, what faces away is its border, seen edge on. */
const WALL = 16
/** Toward the light: upper left, in front (x right, y down, z away). */
const LIGHT = [-0.45, -0.75, -0.5].map((v, _, a) => v / Math.sqrt(a.reduce((s, x) => s + x * x, 0)))
/** The light's bands: N·L above which each starts, its colour's factor; below both, DARK. Facing the viewer is lit full. */
const LIT = [[0.3, 1], [-0.25, 0.84]] as const, DARK = 0.68
/** A crater's walls (digs.ts CRATER: their inset): burnt, by `burnt` (the engine's band: its ground × 0.42) at the rim (its width of the hole's edge), `scorch` further in, lit as the rest; darkened from `near` at the plane to `far` `deep` pixels behind it; outlined (CRATER_EDGE: by `edge`) where they meet the solid's surface. */
const DUG = { burnt: 0.42, scorch: 0.72, near: 1, far: 0.8, deep: 60, edge: 0.45 }
/** The rim: N·V below which the solid turns away, and its factor. */
const RIM = [0.2, 0.55] as const
/** How far past its silhouette the solid behind the plane may be seen (pixels) where its border faces up (a crest); none where it
 *  faces sideways or down (a side cut off: a sliver of it, edge on, would stick out). */
const OVERHANG = 100
/** How far blobs merge, a share of the cell (the smooth minimum's reach): radii stay under (½ − MERGE) cells. */
export const MERGE = 0.1

export type Band = { color: [number, number, number]; width: number }

/** Each pattern's cells (pixels), blob radii (at most (½ − MERGE) · cell: 2 × 2 × 2 cells find them all),
 *  warp (a share of the cell), share of cells empty, and share of blobs in the first colour of two. */
const PATTERN: Record<PatternKind, { cell: number; radius: [number, number]; warp: number; empty: number; split: number }> = {
  dots: { cell: 22, radius: [4, 8.8], warp: 0.12, empty: 0.05, split: 1 }, // the amoebas' (randomamoebas/texture.png)
  pebbles: { cell: 34, radius: [7, 13.5], warp: 0.32, empty: 0.1, split: 0.5 }, // the island's (randomisland/texture.png)
}

/** A generated solid's profile (pillow.ts): its half depth and how far in its sides round; its pattern's seed. */
export type Profile = { halfDepth: number; round: number; seed: number }

export class Layer3dPlugin extends MaterialPluginBase {
  /** The border colour's band (colour 0 … 255, width in pixels; 0: none). */
  band: Band = { color: [0, 0, 0], width: 0 }
  /** The dig field's texture and its size in texels (null: nothing dug). */
  digs: { texture: BaseTexture; width: number; height: number } | null = null
  /** The pattern (null: the model's own colour), its seed. */
  pattern: (NonNullable<Part['pattern']> & { seed: number }) | null = null
  /** The profile and its field's texture (null: the model's own normals). */
  profile: { profile: Profile; texture: BaseTexture; width: number; height: number } | null = null
  /** In front of the play plane, flattened onto it (a part of the play plane: the plane its front, exactly its
   *  mask, the solid behind it), its look as it was. Set before it is first drawn. */
  onPlane = false
  /** In front of the play plane in relief (a skin, index.ts): also cut where it is seen over a hole, that is where the
   *  eye's ray through it meets the plane (else, nearer the eye, it would show over the hole beside its own). */
  front = false

  constructor(material: Material) {
    super(material, 'Layer3d', 200, { LAYER3D: false, LAYER3D_ON_PLANE: false })
    this._enable(true)
  }

  override getClassName() { return 'Layer3dPlugin' }
  override isCompatible() { return true }
  override prepareDefines(defines: Record<string, unknown>) { defines.LAYER3D = true; defines.LAYER3D_ON_PLANE = this.onPlane }
  override getAttributes(attributes: string[]) { for (const a of ['uv2', 'normal']) if (!attributes.includes(a)) attributes.push(a) }
  override getSamplers(samplers: string[]) { samplers.push('layer3dDigTexture', 'layer3dField') }

  override getUniforms(language: ShaderLanguage = ShaderLanguage.GLSL) {
    const ubo = ['layer3dBand', 'layer3dDigInfo', 'layer3dEye', 'layer3dBase', 'layer3dDot', 'layer3dDot2', 'layer3dMore', 'layer3dFieldInfo', 'layer3dProfile']
    return { ubo: ubo.map((name) => ({ name, size: 4, type: 'vec4' })), fragment: code(language).uniforms }
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, subMesh: SubMesh) {
    const rgb = (c: [number, number, number]) => c.map((v) => v / 255) as [number, number, number]
    ubo.updateFloat4('layer3dBand', ...rgb(this.band.color), this.band.width)
    const d = this.digs
    ubo.updateFloat4('layer3dDigInfo', d?.width ?? 1, d?.height ?? 1, SCALE, d ? 1 : 0)
    if (d) ubo.setTexture('layer3dDigTexture', d.texture)
    const camera = scene.activeCamera // (the eye in the mesh's own frame; w: a skin in front)
    if (camera) Vector3.TransformCoordinatesToRef(camera.globalPosition, subMesh.getMesh().getWorldMatrix().invertToRef(INVERSE), EYE)
    ubo.updateFloat4('layer3dEye', EYE.x, EYE.y, EYE.z, camera && this.front ? 1 : 0)
    const p = this.pattern, k = p && PATTERN[p.kind], [base, a, b = a] = p?.colors ?? [[0, 0, 0], [0, 0, 0]]
    ubo.updateFloat4('layer3dBase', ...rgb(base), k?.cell ?? 0)
    ubo.updateFloat4('layer3dDot', ...rgb(a), k?.radius[0] ?? 0)
    ubo.updateFloat4('layer3dDot2', ...rgb(b), k?.radius[1] ?? 0)
    ubo.updateFloat4('layer3dMore', k?.warp ?? 0, k?.empty ?? 0, p?.seed ?? 0, k?.split ?? 1)
    const f = this.profile
    ubo.updateFloat4('layer3dFieldInfo', f?.width ?? 1, f?.height ?? 1, SCALE, f ? 1 : 0)
    ubo.updateFloat4('layer3dProfile', f?.profile.halfDepth ?? 0, f?.profile.round ?? 1, 0, 0)
    if (f) ubo.setTexture('layer3dField', f.texture)
  }

  override getCustomCode(shaderType: string, language: ShaderLanguage = ShaderLanguage.GLSL): Record<string, string> | null {
    const c = code(language)
    if (shaderType === 'vertex') return { CUSTOM_VERTEX_DEFINITIONS: c.vertexDefinitions, CUSTOM_VERTEX_UPDATE_POSITION: c.vertexPosition, CUSTOM_VERTEX_MAIN_END: c.vertexMain }
    if (shaderType !== 'fragment') return null
    return { CUSTOM_FRAGMENT_DEFINITIONS: c.fragmentDefinitions, CUSTOM_FRAGMENT_MAIN_BEGIN: c.fragmentBegin, CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: c.main }
  }
}

const INVERSE = new Matrix(), EYE = new Vector3()
const f = (v: number) => v.toFixed(4)
/** The shader's constants by name ($NAME), the toon light's among them (flora-mesh.ts shades alike). */
export const CONSTANTS: Record<string, string> = {
  WALL: f(WALL), PLANE: f(PLANE), FIELD: f(FIELD), MERGE: f(MERGE), LIGHT: LIGHT.map(f).join(', '), DECODE: `${f(255 / STEPS)} - ${f(NEAR)}`,
  DARK: f(DARK), STEP1: f(LIT[1][1] - DARK), STEP0: f(LIT[0][1] - LIT[1][1]), LIT1: f(LIT[1][0]), LIT0: f(LIT[0][0]),
  OVERHANG: f(OVERHANG), RIMF: f(RIM[1]), RIM: f(RIM[0]), DUG: f(CRATER), BURNT: f(DUG.burnt), SCORCH: f(DUG.scorch), DUGNEAR: f(DUG.near), DUGFAR: f(DUG.far), DUGDEEP: f(DUG.deep), EDGEF: f(DUG.edge),
}

/** The shader's code in a language: material.glsl's sections, its constants filled in. */
function code(language: ShaderLanguage) {
  const lang = language === ShaderLanguage.WGSL ? 'wgsl' : 'glsl', spell = lang === 'wgsl' ? toWgsl : toGlsl
  const sections = new Map<string, string>()
  for (const [, name, body] of SOURCE.matchAll(/^\/\/\/\/ ([\w -]+)\n([\s\S]*?)(?=^\/\/\/\/ |(?![\s\S]))/gm)) sections.set(name.trim(), body.replace(/\$([A-Z0-9]+)/g, (_, k) => CONSTANTS[k]))
  const own = (name: string) => sections.get(`${name} ${lang}`)!
  return {
    uniforms: own('uniforms'), vertexDefinitions: own('vertex-definitions'), vertexPosition: own('vertex-position'), vertexMain: own('vertex-main'),
    fragmentDefinitions: own('fragment-definitions') + spell(sections.get('blobs')!), fragmentBegin: own('fragment-begin'),
    main: spell(sections.get('main')!),
  }
}

/** The common subset as GLSL. */
export function toGlsl(code: string): string {
  return code.replace(/U\((\w+)\)/g, '$1').replace(/V\((\w+)\)/g, '$1').replace(/\bmut /g, '').replace(/\bEYE\b/g, 'vEyePosition')
    .replace(/fn([123]) (\w+)\(vec3 (\w+)\)/g, (_, n, f, a) => ['float', 'vec2', 'vec3'][n - 1] + ' ' + f + '(vec3 ' + a + ')')
    .replace('for (LOOP)', 'for (int i = 0; i < 8; i++)').replace(/TEX\((\w+), /g, 'texture2D($1, ')
}

/** The common subset as WGSL. */
export function toWgsl(code: string): string {
  const T: Record<string, string> = { float: 'f32', vec2: 'vec2f', vec3: 'vec3f', vec4: 'vec4f', bool: 'bool' }
  return code.replace(/U\((\w+)\)/g, 'uniforms.$1').replace(/\bEYE\b/g, 'scene.vEyePosition').replace(/V\((\w+)\)/g, 'fragmentInputs.$1')
    .replace(/fn([123]) (\w+)\(vec3 (\w+)\)/g, (_, n, f, a) => 'fn ' + f + '(' + a + ': vec3f) -> ' + ['f32', 'vec2f', 'vec3f'][n - 1])
    .replace('for (LOOP)', 'for (var i = 0; i < 8; i++)').replace(/TEX\((\w+), ([^;]*)\);/g, 'textureSampleLevel($1, $1Sampler, $2, 0.);')
    .replace(/\bmut (float|vec2|vec3|vec4|bool) (\w+)/g, (_, t, n) => 'var ' + n + ': ' + T[t])
    .replace(/^(\s*)(float|vec2|vec3|vec4|bool) (\w+) =/gm, (_, s, t, n) => s + 'let ' + n + ': ' + T[t] + ' =')
    .replace(/\bvec2\(/g, 'vec2f(').replace(/\bvec3\(/g, 'vec3f(').replace(/\bvec4\(/g, 'vec4f(').replace(/\bfloat\(/g, 'f32(')
    .replace(/\bmod\(([^,]+), 2\.\)/g, '(($1) % 2.)')
    .replace(/\bdFd([xy])\(/g, 'dpd$1(')
    .replace(/(\w+) \+= /g, '$1 = $1 + ')
}
