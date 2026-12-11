// The 3D parts' look, on Babylon's StandardMaterial and the scene's own
// lights, with a material plugin (Babylon's way to extend a material) that
// adds what the 2D ground has: the border colour's band, flat as drawn in 2D,
// inside the border (TEXCOORD_1.x: how far inside it), the holes dug (a cylinder through z per
// circle, from digs.ts: discarded, no remeshing) and their darkened rims;
// the lights' sum in flat bands with crisp, antialiased edges (toon); seen
// through a hole, the inside of the solid as a wall in the border's colour.
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js'
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage.js'
import type { Material } from '@babylonjs/core/Materials/material.js'
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer.js'
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js'
import { NEAR, SCALE, STEPS } from './digs'

/** Light bands of the toon shading. */
const BANDS = 3
/** How near a hole the solid's inside can be seen (pixels): elsewhere, what faces away is its border, seen edge on. */
const WALL = 16

export type Band = { color: [number, number, number]; width: number }

export class Layer3dPlugin extends MaterialPluginBase {
  /** The border colour's band (colour 0 … 255, width in pixels; 0: none). */
  band: Band = { color: [0, 0, 0], width: 0 }
  /** The dig field's texture and its size in texels (null: nothing dug). */
  digs: { texture: BaseTexture; width: number; height: number } | null = null

  constructor(material: Material) {
    super(material, 'Layer3d', 200, { LAYER3D: false })
    this._enable(true)
  }

  override getClassName() { return 'Layer3dPlugin' }
  override isCompatible() { return true }
  override prepareDefines(defines: Record<string, unknown>) { defines.LAYER3D = true }
  override getAttributes(attributes: string[]) { if (!attributes.includes('uv2')) attributes.push('uv2') }
  override getSamplers(samplers: string[]) { samplers.push('layer3dDigTexture') }

  override getUniforms(language: ShaderLanguage = ShaderLanguage.GLSL) {
    const wgsl = language === ShaderLanguage.WGSL
    return {
      ubo: [{ name: 'layer3dBand', size: 4, type: 'vec4' }, { name: 'layer3dDigInfo', size: 4, type: 'vec4' }],
      fragment: wgsl ? 'uniform layer3dBand: vec4f;\nuniform layer3dDigInfo: vec4f;' : 'uniform vec4 layer3dBand;\nuniform vec4 layer3dDigInfo;',
    }
  }

  override bindForSubMesh(ubo: UniformBuffer) {
    const [r, g, b] = this.band.color
    ubo.updateFloat4('layer3dBand', r / 255, g / 255, b / 255, this.band.width)
    const d = this.digs
    ubo.updateFloat4('layer3dDigInfo', d?.width ?? 1, d?.height ?? 1, SCALE, d ? 1 : 0)
    if (d) ubo.setTexture('layer3dDigTexture', d.texture)
  }

  override getCustomCode(shaderType: string, language: ShaderLanguage = ShaderLanguage.GLSL): Record<string, string> | null {
    const wgsl = language === ShaderLanguage.WGSL
    if (shaderType === 'vertex') return wgsl ? {
      CUSTOM_VERTEX_DEFINITIONS: '#ifndef UV2\nattribute uv2: vec2f;\n#endif\nvarying vLayer3d: vec4f;',
      CUSTOM_VERTEX_MAIN_BEGIN: 'vertexOutputs.vLayer3d = vec4f(input.position.xy, input.uv2.x, 0.);',
    } : {
      CUSTOM_VERTEX_DEFINITIONS: '#ifndef UV2\nattribute vec2 uv2;\n#endif\nvarying vec4 vLayer3d;',
      CUSTOM_VERTEX_MAIN_BEGIN: 'vLayer3d = vec4(position.xy, uv2.x, 0.);',
    }
    if (shaderType !== 'fragment') return null
    const decode = `* ${255 / STEPS} - ${NEAR.toFixed(1)}`
    return wgsl ? {
      CUSTOM_FRAGMENT_DEFINITIONS: `varying vLayer3d: vec4f;
var layer3dDigTextureSampler: sampler;
var layer3dDigTexture: texture_2d<f32>;
fn layer3dToon(x: vec3f) -> vec3f { let t = x * ${BANDS}.; let w = fwidth(t); return (floor(t) + smoothstep(1. - w, vec3f(1.), fract(t))) / ${BANDS}.; }`,
      CUSTOM_FRAGMENT_MAIN_BEGIN: `var layer3dCut = vec2f(1e4);
if (uniforms.layer3dDigInfo.w > 0.) {
  layer3dCut = textureSample(layer3dDigTexture, layer3dDigTextureSampler, (fragmentInputs.vLayer3d.xy / uniforms.layer3dDigInfo.z + 0.5) / uniforms.layer3dDigInfo.xy).rg ${decode};
}
if (layer3dCut.x < 0.) { discard; }`,
      CUSTOM_FRAGMENT_UPDATE_DIFFUSE: 'if (layer3dCut.y < 0.) { baseColor = vec4f(baseColor.rgb * 0.5, baseColor.a); }',
      '!aggShadow=aggShadow\\/numLights;': 'aggShadow=aggShadow/numLights;diffuseBase=layer3dToon(diffuseBase);',
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `if (fragmentInputs.vLayer3d.z < uniforms.layer3dBand.w) { color = vec4f(uniforms.layer3dBand.rgb * select(1., 0.5, layer3dCut.y < 0.), 1.); }
if (layer3dCut.x < ${WALL}. && dot(normalW, viewDirectionW) < 0.) { color = vec4f(uniforms.layer3dBand.rgb * 0.45, 1.); }`,
    } : {
      CUSTOM_FRAGMENT_DEFINITIONS: `varying vec4 vLayer3d;
uniform sampler2D layer3dDigTexture;
vec3 layer3dToon(vec3 x) { vec3 t = x * ${BANDS}.; vec3 w = fwidth(t); return (floor(t) + smoothstep(1. - w, vec3(1.), fract(t))) / ${BANDS}.; }`,
      CUSTOM_FRAGMENT_MAIN_BEGIN: `vec2 layer3dCut = vec2(1e4);
if (layer3dDigInfo.w > 0.) layer3dCut = texture2D(layer3dDigTexture, (vLayer3d.xy / layer3dDigInfo.z + 0.5) / layer3dDigInfo.xy).rg ${decode};
if (layer3dCut.x < 0.) discard;`,
      CUSTOM_FRAGMENT_UPDATE_DIFFUSE: 'if (layer3dCut.y < 0.) baseColor.rgb *= 0.5;',
      '!aggShadow=aggShadow\\/numLights;': 'aggShadow=aggShadow/numLights;diffuseBase=layer3dToon(diffuseBase);',
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `if (vLayer3d.z < layer3dBand.w) color = vec4(layer3dBand.rgb * (layer3dCut.y < 0. ? 0.5 : 1.), 1.);
if (layer3dCut.x < ${WALL}. && dot(normalW, viewDirectionW) < 0.) color = vec4(layer3dBand.rgb * 0.45, 1.);`,
    }
  }
}
