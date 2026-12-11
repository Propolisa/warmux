// The world renderer's WebGL2 backend (backend.ts), on Babylon's ThinEngine:
// one shader drawing instanced quads, batch after batch.
import { ThinEngine } from '@babylonjs/core/Engines/thinEngine.js'
import { Constants } from '@babylonjs/core/Engines/constants.js'
import { Buffer, VertexBuffer } from '@babylonjs/core/Buffers/buffer.js'
import { ThinTexture } from '@babylonjs/core/Materials/Textures/thinTexture.js'
import type { InternalTexture } from '@babylonjs/core/Materials/Textures/internalTexture.js'
import type { Effect } from '@babylonjs/core/Materials/effect.js'
import '@babylonjs/core/Engines/Extensions/engine.rawTexture.js'
import '@babylonjs/core/Engines/Extensions/engine.alpha.js'
import '@babylonjs/core/Engines/Extensions/engine.dynamicBuffer.js'
import { QUAD_FLOATS, type Backend, type Texture } from './backend'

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
const fragmentSource = `precision highp float;
uniform sampler2D image;
uniform vec2 size;
varying vec2 texel;
varying vec4 rect, color;
void main() {
  vec2 box = clamp(fwidth(texel), 1e-5, 1.0);
  vec2 t = texel - 0.5 * box;
  vec2 st = clamp(floor(t) + clamp((fract(t) - (1.0 - box)) / box, 0.0, 1.0) + 0.5, rect.xy, rect.zw);
  gl_FragColor = texture2D(image, st / size).bgra * color;
}`

type GLTexture = Texture & { internal: InternalTexture; thin: ThinTexture }

export function createWebGL(canvas: HTMLCanvasElement, antialias: boolean): Backend | null {
  const gl = canvas.getContext('webgl2', { antialias, alpha: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance' })
  if (!gl) return null
  const engine = new ThinEngine(gl, antialias, { audioEngine: false } as never)
  const effect: Effect = engine.createEffect({ vertexSource, fragmentSource },
    { attributes: ['corner', 'source', 'transform', 'place', 'tint'], uniformsNames: ['frame', 'size'], samplers: ['image'], defines: '', indexParameters: undefined } as never,
    engine)
  const corners = new VertexBuffer(engine, new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 'corner', { updatable: false, size: 2 })
  const indices = engine.createIndexBuffer(new Uint16Array([0, 1, 2, 0, 2, 3]))
  let capacity = 0, instances: Buffer | null = null, buffers: Record<string, VertexBuffer> = {}
  const reserve = (count: number) => {
    if (count <= capacity) return
    instances?.dispose()
    capacity = Math.max(1024, 2 ** Math.ceil(Math.log2(count)))
    instances = new Buffer(engine, new Float32Array(capacity * QUAD_FLOATS), true, QUAD_FLOATS, false, true)
    buffers = { corner: corners }
    ;['source', 'transform', 'place', 'tint'].forEach((kind, i) => (buffers[kind] = instances!.createVertexBuffer(kind, i * 4, 4, QUAD_FLOATS, true)))
  }
  let frame: [number, number] = [1, 1]

  return {
    maxTextureSize: engine.getCaps().maxTextureSize,
    texture(width, height) {
      const internal = engine.createRawTexture(new Uint8Array(width * height * 4), width, height, Constants.TEXTUREFORMAT_RGBA,
        false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE)
      internal.wrapU = internal.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE
      const thin = new ThinTexture(internal)
      thin.wrapU = thin.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE
      return { width, height, internal, thin } as GLTexture
    },
    upload(texture, x, y, width, height, pixels) {
      engine.updateTextureData((texture as GLTexture).internal, pixels, x, y, width, height)
    },
    release(texture) { (texture as GLTexture).internal.dispose() },
    begin(size, zoom) {
      if (!effect.isReady()) return false
      if (canvas.width !== engine.getRenderWidth(true) || canvas.height !== engine.getRenderHeight(true)) engine.setSize(canvas.width, canvas.height)
      frame = size
      engine.beginFrame()
      engine.clear({ r: 0, g: 0, b: 0, a: 1 }, true, false, false)
      const [w, h] = [size[0] * zoom, size[1] * zoom]
      const [x, y] = [Math.floor((canvas.width - w) / 2), Math.floor((canvas.height - h) / 2)]
      engine.setViewport({ x: x / canvas.width, y: y / canvas.height, width: w / canvas.width, height: h / canvas.height })
      engine.enableEffect(effect)
      engine.setState(false)
      engine.setDepthBuffer(false)
      engine.setAlphaMode(Constants.ALPHA_PREMULTIPLIED)
      return true
    },
    draw(texture, quads, count) {
      reserve(count)
      instances!.updateDirectly(quads.subarray(0, count * QUAD_FLOATS), 0, count)
      engine.bindBuffers(buffers, indices, effect)
      effect.setFloat2('frame', frame[0], frame[1])
      effect.setFloat2('size', texture.width, texture.height)
      effect.setTexture('image', (texture as GLTexture).thin)
      engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 6, count)
    },
    end() { engine.endFrame() },
    dispose() { engine.dispose() },
  }
}
