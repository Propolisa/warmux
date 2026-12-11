// The world renderer's WebGL2 backend (backend.ts), on Babylon's ThinEngine:
// one shader drawing instanced quads, batch after batch, one drawing the
// vector art's meshes with their paints, one marking polygons in the stencil
// (to clip to them, even-odd) and one drawing the ground's tiles over its layer.
import { ThinEngine } from '@babylonjs/core/Engines/thinEngine.js'
import { Constants } from '@babylonjs/core/Engines/constants.js'
import { Buffer, VertexBuffer } from '@babylonjs/core/Buffers/buffer.js'
import { ThinTexture } from '@babylonjs/core/Materials/Textures/thinTexture.js'
import type { InternalTexture } from '@babylonjs/core/Materials/Textures/internalTexture.js'
import type { Effect } from '@babylonjs/core/Materials/effect.js'
import type { RenderTargetWrapper } from '@babylonjs/core/Engines/renderTargetWrapper.js'
import '@babylonjs/core/Engines/Extensions/engine.rawTexture.js'
import '@babylonjs/core/Engines/Extensions/engine.alpha.js'
import '@babylonjs/core/Engines/Extensions/engine.dynamicBuffer.js'
import '@babylonjs/core/Engines/Extensions/engine.renderTarget.js'
import { QUAD_FLOATS, type Backend, type Mesh, type Texture } from './backend'
import { RAMP, VERTEX_FLOATS } from './art'

const vertexSource = `precision highp float;
attribute vec2 corner;
attribute vec4 source, transform, place, tint;
uniform vec2 frame;
varying vec2 texel;
varying vec4 rect, color;
void main() {
  vec2 p = corner * source.zw;
  vec2 xy = mat2(transform.xy, transform.zw) * p + place.xy;
  gl_Position = vec4(xy / frame * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
  texel = source.xy + p * place.z;
  rect = vec4(source.xy + 0.5, source.xy + source.zw * place.z - 0.5);
  color = vec4(tint.rgb * tint.a, tint.a);
}`
// Sharp bilinear: the texel's own colour inside, a blend with its neighbour
// over the last screen pixel before the edge (texels stay crisp when magnified,
// rotated ones without jaggies).
const sharp = `uniform sampler2D image;
uniform vec2 size;
varying vec2 texel;
varying vec4 rect, color;
vec4 sharp() {
  vec2 box = clamp(fwidth(texel), 1e-5, 1.0);
  vec2 t = texel - 0.5 * box;
  vec2 st = clamp(floor(t) + clamp((fract(t) - (1.0 - box)) / box, 0.0, 1.0) + 0.5, rect.xy, rect.zw);
  return texture2D(image, st / size).bgra;
}`
const fragmentSource = `precision highp float;
${sharp}
void main() { gl_FragColor = sharp() * color; }`

// A ground tile: its pixels (sharp) over the layer (the generated ground's
// shapes, drawn this frame), then darkened and dug as the mask says, the
// mask filtered and cut at each step's middle over one screen pixel: the edges of holes are
// smooth curves at any zoom, as they are the original's pixels at 1. Where
// the ground is empty all around (3 x 3 pixels), nothing: the shapes' slivers
// that its pixels miss.
const groundFragmentSource = `precision highp float;
${sharp}
uniform sampler2D mask, layer;
uniform vec4 layerRect;
uniform float layered;
float edge(float v) { return clamp((v - 0.5) / max(fwidth(v), 1e-4) + 0.5, 0.0, 1.0); }
void main() {
  vec4 c = sharp();
  if (layered > 0.5) c += texture2D(layer, (gl_FragCoord.xy - layerRect.xy) / layerRect.zw) * (1.0 - c.a);
  vec3 m = texture2D(mask, texel / size).rgb;
  float empty = min(min(texture2D(mask, (texel + vec2(-0.5, -0.5)) / size).b, texture2D(mask, (texel + vec2(0.5, -0.5)) / size).b),
                    min(texture2D(mask, (texel + vec2(-0.5, 0.5)) / size).b, texture2D(mask, (texel + vec2(0.5, 0.5)) / size).b));
  float halved = m.g * 255.0 / 32.0, times = 0.0;
  for (int k = 0; k < 7; k++) times += edge(halved - float(k));
  c.rgb *= exp2(-times);
  gl_FragColor = c * (1.0 - edge(m.r)) * step(empty, 0.999) * color;
}`

// Polygons, their pixels mapped to view pixels, into the stencil only.
const clipVertexSource = `precision highp float;
attribute vec2 position;
uniform vec2 frame;
uniform vec3 mapX, mapY;
void main() {
  vec3 p = vec3(position, 1.0);
  gl_Position = vec4(vec2(dot(mapX, p), dot(mapY, p)) / frame * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}`
const clipFragmentSource = `precision highp float;
void main() { gl_FragColor = vec4(0.0); }`

// Meshes: image pixels mapped to view pixels; each vertex carries its paint
// (art.ts): flat (the first stop), linear or radial (a ramp row, t from the
// paint's space), or a picture (texels of a texture, times the first stop).
const meshVertexSource = `precision highp float;
attribute vec2 position;
attribute vec4 paint;
attribute vec3 paintU, paintV, focal;
uniform vec2 frame;
uniform vec3 mapX, mapY;
varying vec2 uv;
varying vec4 kind;
varying vec3 focus;
void main() {
  vec3 p = vec3(position, 1.0);
  gl_Position = vec4(vec2(dot(mapX, p), dot(mapY, p)) / frame * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
  uv = vec2(dot(paintU, p), dot(paintV, p));
  kind = paint;
  focus = focal;
}`
const meshFragmentSource = `precision highp float;
uniform sampler2D ramps, picture;
uniform vec2 rows, pictureSize;
uniform vec4 tint;
varying vec2 uv;
varying vec4 kind; // type, spread, ramp row, texture
varying vec3 focus;
vec2 spread(vec2 t, float s) {
  if (s < 0.5) return clamp(t, 0.0, 1.0);
  if (s < 1.5) return 1.0 - abs(mod(t, 2.0) - 1.0);
  return fract(t);
}
// The two-point conical gradient: circles from the focal one (focus.xy, radius
// focus.z) at t = 0 to the unit circle at the origin at t = 1.
float radial(vec2 p) {
  vec2 d = p - focus.xy, cd = -focus.xy;
  float dr = 1.0 - focus.z;
  float a = dot(cd, cd) - dr * dr, b = dot(d, cd) + focus.z * dr, c = dot(d, d) - focus.z * focus.z;
  if (abs(a) < 1e-5) return c / (2.0 * b);
  return (b + sqrt(max(b * b - a * c, 0.0))) / a;
}
void main() {
  float row = (kind.z + 0.5) / rows.y;
  vec4 first = texture2D(ramps, vec2(0.5 / ${RAMP}.0, row));
  vec4 color = first;
  if (kind.x > 2.5) color = texture2D(picture, spread(uv / pictureSize, kind.y)) * first;
  else if (kind.x > 0.5) {
    float t = spread(vec2(kind.x < 1.5 ? uv.x : radial(uv)), kind.y).x;
    color = texture2D(ramps, vec2((t * ${RAMP - 1}.0 + 0.5) / ${RAMP}.0, row));
  }
  gl_FragColor = color * vec4(tint.rgb * tint.a, tint.a);
}`

type GLTexture = Texture & { internal: InternalTexture; thin: ThinTexture }
type GLMesh = Mesh & { buffers: Record<string, VertexBuffer>; array: WebGLVertexArrayObject | null; indices: ReturnType<ThinEngine['createIndexBuffer']>; ramps: ThinTexture; rows: number
  pictures: { thin: ThinTexture; width: number; height: number }[] }

export function createWebGL(canvas: HTMLCanvasElement, antialias: boolean): Backend | null {
  const gl = canvas.getContext('webgl2', { antialias, alpha: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance' })
  if (!gl) return null
  const engine = new ThinEngine(gl, antialias, { audioEngine: false } as never)
  const shader = (vertexSource: string, fragmentSource: string, attributes: string[], uniformsNames: string[], samplers: string[]): Effect =>
    engine.createEffect({ vertexSource, fragmentSource }, { attributes, uniformsNames, samplers, defines: '', indexParameters: undefined } as never, engine)
  const quadAttributes = ['corner', 'source', 'transform', 'place', 'tint']
  const effect = shader(vertexSource, fragmentSource, quadAttributes, ['frame', 'size'], ['image'])
  const groundEffect = shader(vertexSource, groundFragmentSource, quadAttributes, ['frame', 'size', 'layerRect', 'layered'], ['image', 'mask', 'layer'])
  const meshEffect = shader(meshVertexSource, meshFragmentSource, ['position', 'paint', 'paintU', 'paintV', 'focal'],
    ['frame', 'mapX', 'mapY', 'rows', 'pictureSize', 'tint'], ['ramps', 'picture'])
  const clipEffect = shader(clipVertexSource, clipFragmentSource, ['position'], ['frame', 'mapX', 'mapY'], [])
  const effects = [effect, groundEffect, meshEffect, clipEffect]
  const raw = (pixels: Uint8Array, width: number, height: number, mipmaps: boolean) => {
    const internal = engine.createRawTexture(pixels, width, height, Constants.TEXTUREFORMAT_RGBA, mipmaps, false,
      mipmaps ? Constants.TEXTURE_TRILINEAR_SAMPLINGMODE : Constants.TEXTURE_BILINEAR_SAMPLINGMODE)
    const thin = new ThinTexture(internal)
    thin.wrapU = thin.wrapV = internal.wrapU = internal.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE
    return thin
  }
  const noPicture = raw(new Uint8Array(4), 1, 1, false)
  const corners = new VertexBuffer(engine, new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 'corner', { updatable: false, size: 2 })
  const indices = engine.createIndexBuffer(new Uint16Array([0, 1, 2, 0, 2, 3]))
  // Each shader's attributes in vertex array objects of their own: bound one
  // after the other, the quads' instancing would leak into the meshes.
  let capacity = 0, instances: Buffer | null = null
  const quadArrays = new Map<Effect, WebGLVertexArrayObject>()
  const quads = (shader: Effect, data: Float32Array, count: number) => {
    if (count > capacity) {
      instances?.dispose()
      quadArrays.forEach((array) => engine.releaseVertexArrayObject(array))
      quadArrays.clear()
      capacity = Math.max(1024, 2 ** Math.ceil(Math.log2(count)))
      instances = new Buffer(engine, new Float32Array(capacity * QUAD_FLOATS), true, QUAD_FLOATS, false, true)
    }
    instances!.updateDirectly(data.subarray(0, count * QUAD_FLOATS), 0, count)
    let array = quadArrays.get(shader)
    if (!array) {
      const buffers: Record<string, VertexBuffer> = { corner: corners }
      ;['source', 'transform', 'place', 'tint'].forEach((kind, i) => (buffers[kind] = instances!.createVertexBuffer(kind, i * 4, 4, QUAD_FLOATS, true)))
      quadArrays.set(shader, (array = engine.recordVertexArrayObject(buffers, indices, shader)))
    }
    engine.bindVertexArrayObject(array, indices)
  }
  // Polygons' points, on the GPU from their first clip (by their array).
  const polygons = new WeakMap<Float32Array, WebGLVertexArrayObject>()
  let clipped: { polygon: Float32Array; m: ArrayLike<number> } | null = null
  // The ground's layer: the view's size, with a stencil for the polygons.
  let layer: RenderTargetWrapper | null = null, layerTexture: ThinTexture | null = null
  let view: [number, number] = [1, 1] // the frame, in view pixels
  let viewport = { x: 0, y: 0, width: 1, height: 1 } // on the canvas, in pixels
  const map = (shader: Effect, m: ArrayLike<number>) => {
    shader.setFloat2('frame', view[0], view[1])
    shader.setFloat3('mapX', m[0], m[2], m[4])
    shader.setFloat3('mapY', m[1], m[3], m[5])
  }
  const stencil = (func: number, pass: number) => {
    const s = engine.stencilState
    s.stencilTest = true
    s.stencilFunc = s.stencilBackFunc = func
    s.stencilFuncRef = 0
    s.stencilFuncMask = s.stencilMask = 0xff
    s.stencilOpStencilFail = s.stencilBackOpStencilFail = s.stencilOpDepthFail = s.stencilBackOpDepthFail = Constants.KEEP
    s.stencilOpStencilDepthPass = s.stencilBackOpStencilDepthPass = pass
  }

  return {
    canvas,
    maxTextureSize: engine.getCaps().maxTextureSize,
    texture(width, height) {
      const internal = engine.createRawTexture(new Uint8Array(width * height * 4), width, height,
        Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE)
      const thin = new ThinTexture(internal)
      thin.wrapU = thin.wrapV = internal.wrapU = internal.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE
      return { width, height, internal, thin } as GLTexture
    },
    upload(texture, x, y, width, height, pixels) {
      engine.updateTextureData((texture as GLTexture).internal, pixels, x, y, width, height)
    },
    release(texture) { (texture as GLTexture).internal.dispose() },
    begin(frame, zoom, scale) {
      if (!effects.every((e) => e.isReady())) return false
      if (canvas.width !== engine.getRenderWidth(true) || canvas.height !== engine.getRenderHeight(true)) engine.setSize(canvas.width, canvas.height)
      view = [frame[0] / scale, frame[1] / scale]
      engine.beginFrame()
      engine.clear({ r: 0, g: 0, b: 0, a: 1 }, true, false, false)
      const [w, h] = [Math.round(frame[0] * zoom), Math.round(frame[1] * zoom)]
      viewport = { x: Math.floor((canvas.width - w) / 2), y: Math.floor((canvas.height - h) / 2), width: w, height: h }
      engine.setViewport({ x: viewport.x / canvas.width, y: viewport.y / canvas.height, width: w / canvas.width, height: h / canvas.height })
      engine.setState(false)
      engine.setDepthBuffer(false)
      engine.setAlphaMode(Constants.ALPHA_PREMULTIPLIED)
      return true
    },
    draw(texture, data, count) {
      engine.enableEffect(effect)
      quads(effect, data, count)
      effect.setFloat2('frame', view[0], view[1])
      effect.setFloat2('size', texture.width, texture.height)
      effect.setTexture('image', (texture as GLTexture).thin)
      engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 6, count)
    },
    mesh(data) {
      const vertices = new Buffer(engine, data.vertices, false, VERTEX_FLOATS)
      const buffers: Record<string, VertexBuffer> = {}
      ;([['position', 0, 2], ['paint', 2, 4], ['paintU', 6, 3], ['paintV', 9, 3], ['focal', 12, 3]] as const)
        .forEach(([kind, offset, size]) => (buffers[kind] = vertices.createVertexBuffer(kind, offset, size)))
      return {
        frames: data.frames, buffers, array: null, indices: engine.createIndexBuffer(data.indices),
        ramps: raw(data.ramps, RAMP, data.paints, false), rows: data.paints,
        pictures: data.textures.map((t) => ({ thin: raw(t.pixels, t.width, t.height, true), width: t.width, height: t.height })),
      } satisfies GLMesh
    },
    drawMesh(mesh, frame, m, tint) {
      const gl = mesh as GLMesh, { indices, ramps, rows, pictures, frames } = gl
      engine.enableEffect(meshEffect)
      engine.bindVertexArrayObject((gl.array ??= engine.recordVertexArrayObject(gl.buffers, indices, meshEffect)), indices)
      map(meshEffect, m)
      meshEffect.setFloat2('rows', RAMP, rows)
      meshEffect.setFloat4('tint', tint[0], tint[1], tint[2], tint[3])
      meshEffect.setTexture('ramps', ramps)
      for (const run of frames[frame].runs) {
        const picture = pictures[run.texture]
        meshEffect.setTexture('picture', picture?.thin ?? noPicture)
        meshEffect.setFloat2('pictureSize', picture?.width ?? 1, picture?.height ?? 1)
        engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, run.first, run.count)
      }
    },
    // The polygon's fan inverts the stencil (odd: inside), what follows is
    // drawn where it is odd; at the end the fan zeroes it again.
    clip(polygon, m) {
      const fan = (pass: number) => {
        const { polygon, m } = clipped!
        engine.enableEffect(clipEffect)
        let array = polygons.get(polygon)
        if (!array) polygons.set(polygon, (array = engine.recordVertexArrayObject(
          { position: new VertexBuffer(engine, polygon, 'position', { updatable: false, size: 2 }) }, null, clipEffect)))
        engine.bindVertexArrayObject(array, null)
        map(clipEffect, m)
        engine.setColorWrite(false)
        stencil(Constants.ALWAYS, pass)
        engine.drawArraysType(Constants.MATERIAL_TriangleFanDrawMode, 0, polygon.length / 2)
        engine.setColorWrite(true)
      }
      if (clipped) {
        fan(Constants.ZERO)
        engine.stencilState.stencilTest = false
      }
      clipped = polygon && { polygon, m: Array.from(m) }
      if (!clipped) return
      fan(Constants.INVERT)
      stencil(Constants.NOTEQUAL, Constants.KEEP)
    },
    layer(on) {
      if (on) {
        const { width, height } = viewport
        if (layer?.width !== width || layer?.height !== height) {
          layer?.dispose()
          layer = engine.createRenderTargetTexture({ width, height }, { generateMipMaps: false, generateDepthBuffer: true, generateStencilBuffer: true,
            samples: antialias ? 4 : 1, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE, type: Constants.TEXTURETYPE_UNSIGNED_BYTE })
          layerTexture = new ThinTexture(layer.texture)
        }
        engine.bindFramebuffer(layer!, 0, undefined, undefined, true)
        engine.clear({ r: 0, g: 0, b: 0, a: 0 }, true, false, true)
      } else {
        engine.unBindFramebuffer(layer!)
        engine.setViewport({ x: viewport.x / canvas.width, y: viewport.y / canvas.height, width: viewport.width / canvas.width, height: viewport.height / canvas.height })
      }
    },
    drawGround(texture, mask, quad, layered) {
      engine.enableEffect(groundEffect)
      quads(groundEffect, quad, 1)
      groundEffect.setFloat2('frame', view[0], view[1])
      groundEffect.setFloat2('size', texture.width, texture.height)
      groundEffect.setTexture('image', (texture as GLTexture).thin)
      groundEffect.setTexture('mask', (mask as GLTexture).thin)
      groundEffect.setTexture('layer', layered ? layerTexture : noPicture)
      groundEffect.setFloat4('layerRect', viewport.x, viewport.y, viewport.width, viewport.height)
      groundEffect.setFloat('layered', layered ? 1 : 0)
      engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 6, 1)
    },
    end() { engine.endFrame() },
    dispose() { layer?.dispose(); engine.dispose() },
  }
}
