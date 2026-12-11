// The world renderer's WebGPU backend (backend.ts): webgl.ts's shaders in
// WGSL, the same draws in the same order. Per frame, what the draws need (a
// uniform slot each, the quads' instances) is gathered in memory and written
// before the frame's commands are submitted; written to again mid-frame, a
// texture that was drawn from first has the commands so far submitted (the
// queue runs writes before commands submitted after them).
import { QUAD_FLOATS, type Backend, type Mesh, type Texture } from './backend'
import { RAMP, VERTEX_FLOATS } from './art'

// TypeScript's DOM types have no WebGPU yet.
/* eslint-disable @typescript-eslint/no-explicit-any */
type GPU = any
const BUFFER = { INDEX: 0x10, VERTEX: 0x20, UNIFORM: 0x40, COPY_DST: 0x8 }
const TEXTURE = { COPY_DST: 0x2, TEXTURE_BINDING: 0x4, RENDER_ATTACHMENT: 0x10 }
const STAGE = { VERTEX: 0x1, FRAGMENT: 0x2 }

// The uniforms of a draw, in a slot of SLOT bytes (the offset alignment).
const shaders = `
struct U { frame: vec2f, size: vec2f, mapX: vec4f, mapY: vec4f, tint: vec4f, layerRect: vec4f, rows: vec2f, layered: f32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var t0: texture_2d<f32>;
@group(0) @binding(3) var t1: texture_2d<f32>;
@group(0) @binding(4) var t2: texture_2d<f32>;

fn toClip(xy: vec2f) -> vec4f { return vec4f(xy / u.frame * vec2f(2, -2) + vec2f(-1, 1), 0, 1); }
fn mapped(position: vec2f) -> vec4f { let p = vec3f(position, 1); return toClip(vec2f(dot(u.mapX.xyz, p), dot(u.mapY.xyz, p))); }

struct Quad { @builtin(position) position: vec4f, @location(0) texel: vec2f, @location(1) rect: vec4f, @location(2) color: vec4f }
@vertex fn quad(@builtin(vertex_index) i: u32, @location(0) source: vec4f, @location(1) transform: vec4f, @location(2) place: vec4f, @location(3) tint: vec4f) -> Quad {
  var corners = array(vec2f(0, 0), vec2f(1, 0), vec2f(1, 1), vec2f(0, 0), vec2f(1, 1), vec2f(0, 1));
  let p = corners[i] * source.zw;
  var q: Quad;
  q.position = toClip(mat2x2f(transform.xy, transform.zw) * p + place.xy);
  q.texel = source.xy + p * place.z;
  q.rect = vec4f(source.xy + 0.5, source.xy + source.zw * place.z - 0.5);
  q.color = vec4f(tint.rgb * tint.a, tint.a);
  return q;
}
// Sharp bilinear (webgl.ts).
fn sharp(q: Quad) -> vec4f {
  let box = clamp(fwidth(q.texel), vec2f(1e-5), vec2f(1));
  let t = q.texel - 0.5 * box;
  let st = clamp(floor(t) + clamp((fract(t) - (1 - box)) / box, vec2f(0), vec2f(1)) + 0.5, q.rect.xy, q.rect.zw);
  return textureSampleLevel(t0, linearSampler, st / u.size, 0).bgra;
}
@fragment fn image(q: Quad) -> @location(0) vec4f { return sharp(q) * q.color; }

// A ground tile (webgl.ts): t1 its mask, t2 the layer.
fn mask(texel: vec2f) -> vec4f { return textureSampleLevel(t1, linearSampler, texel / u.size, 0); }
fn edge(v: f32, width: f32) -> f32 { return clamp((v - 0.5) / max(width, 1e-4) + 0.5, 0, 1); }
@fragment fn ground(q: Quad) -> @location(0) vec4f {
  var c = sharp(q);
  let m = mask(q.texel);
  let halved = m.g * 255 / 32;
  let w = fwidth(halved);
  let dug = edge(m.r, fwidth(m.r));
  if (u.layered > 0.5) {
    let at = vec2i(q.position.xy - u.layerRect.xy);
    c += textureLoad(t2, clamp(at, vec2i(0), vec2i(u.layerRect.zw) - 1), 0) * (1 - c.a);
  }
  let empty = min(min(mask(q.texel + vec2f(-0.5, -0.5)).b, mask(q.texel + vec2f(0.5, -0.5)).b),
                  min(mask(q.texel + vec2f(-0.5, 0.5)).b, mask(q.texel + vec2f(0.5, 0.5)).b));
  var times = 0.0;
  for (var k = 0; k < 7; k++) { times += edge(halved - f32(k), w); }
  return vec4f(c.rgb * exp2(-times), c.a) * (1 - dug) * step(empty, 0.999) * q.color;
}

// Polygons into the stencil only.
@vertex fn outline(@location(0) position: vec2f) -> @builtin(position) vec4f { return mapped(position); }
@fragment fn nothing() -> @location(0) vec4f { return vec4f(0); }

// Meshes (webgl.ts): t0 the ramps, t1 the picture.
struct Paint { @builtin(position) position: vec4f, @location(0) uv: vec2f, @location(1) kind: vec4f, @location(2) focus: vec3f }
@vertex fn mesh(@location(0) position: vec2f, @location(1) paint: vec4f, @location(2) paintU: vec3f, @location(3) paintV: vec3f, @location(4) focal: vec3f) -> Paint {
  let p = vec3f(position, 1);
  return Paint(mapped(position), vec2f(dot(paintU, p), dot(paintV, p)), paint, focal);
}
fn spread(t: vec2f, s: f32) -> vec2f {
  if (s < 0.5) { return clamp(t, vec2f(0), vec2f(1)); }
  if (s < 1.5) { return 1 - abs(t - 2 * floor(t / 2) - 1); }
  return fract(t);
}
fn radial(p: vec2f, focus: vec3f) -> f32 {
  let d = p - focus.xy;
  let cd = -focus.xy;
  let dr = 1 - focus.z;
  let a = dot(cd, cd) - dr * dr;
  let b = dot(d, cd) + focus.z * dr;
  let c = dot(d, d) - focus.z * focus.z;
  if (abs(a) < 1e-5) { return c / (2 * b); }
  return (b + sqrt(max(b * b - a * c, 0))) / a;
}
@fragment fn paint(f: Paint) -> @location(0) vec4f {
  let row = (f.kind.z + 0.5) / u.rows.y;
  let at = f.uv / vec2f(textureDimensions(t1));
  let dx = dpdx(at);
  let dy = dpdy(at);
  let first = textureSampleLevel(t0, linearSampler, vec2f(0.5 / ${RAMP}, row), 0);
  var color = first;
  if (f.kind.x > 2.5) { color = textureSampleGrad(t1, linearSampler, spread(at, f.kind.y), dx, dy) * first; }
  else if (f.kind.x > 0.5) {
    let t = spread(vec2f(select(radial(f.uv, f.focus), f.uv.x, f.kind.x < 1.5)), f.kind.y).x;
    color = textureSampleLevel(t0, linearSampler, vec2f((t * ${RAMP - 1} + 0.5) / ${RAMP}, row), 0);
  }
  return color * vec4f(u.tint.rgb * u.tint.a, u.tint.a);
}`
const SLOT = 256, SLOTS = 1024

type GPUTex = Texture & { gpu: GPU; id: number }
type GPUMesh = Mesh & { vertices: GPU; indices: GPU; groups: GPU[]; rows: number }

/**
 * The WebGPU backend, or null where there is none (no WebGPU, no adapter, or
 * it failed); `lost` settles if its device is lost (not disposed), e.g. where
 * a canvas cannot show WebGPU (headless browsers without a GPU).
 */
export async function createWebGPU(canvas: HTMLCanvasElement, antialias: boolean): Promise<(Backend & { lost: Promise<void> }) | null> {
  try {
    const gpu = (navigator as unknown as { gpu?: GPU }).gpu
    const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return null
    const device = await adapter.requestDevice({ requiredLimits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D } })
    device.addEventListener('uncapturederror', (e: GPU) => console.warn('[warmux] WebGPU:', e.error.message))
    const context = canvas.getContext('webgpu') as GPU
    const format = gpu.getPreferredCanvasFormat()
    context.configure({ device, format, alphaMode: 'opaque' })
    let disposed = false
    const b = backend(canvas, device, context, format, antialias ? 4 : 1)
    const lost = device.lost.then((info: GPU) => {
      if (disposed) return new Promise<void>(() => {})
      console.warn('[warmux] WebGPU device lost:', info.message)
    })
    return { ...b, lost, dispose() { disposed = true; b.dispose() } }
  } catch (err) {
    console.warn('[warmux] no WebGPU:', err)
    return null
  }
}

function backend(canvas: HTMLCanvasElement, device: GPU, context: GPU, format: string, samples: number): Backend {
  const { queue } = device
  const module = device.createShaderModule({ code: shaders })
  const textureEntry = (binding: number) => ({ binding, visibility: STAGE.FRAGMENT, texture: {} })
  const bindings = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: STAGE.VERTEX | STAGE.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 96 } },
    { binding: 1, visibility: STAGE.FRAGMENT, sampler: {} }, textureEntry(2), textureEntry(3), textureEntry(4)] })
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindings] })
  const floats = (location: number, offset: number, n: number) => ({ shaderLocation: location, offset: offset * 4, format: n > 1 ? `float32x${n}` : 'float32' })
  const quadBuffers = [{ arrayStride: QUAD_FLOATS * 4, stepMode: 'instance', attributes: [0, 1, 2, 3].map((k) => floats(k, k * 4, 4)) }]
  const meshBuffers = [{ arrayStride: VERTEX_FLOATS * 4, attributes: [floats(0, 0, 2), floats(1, 2, 4), floats(2, 6, 3), floats(3, 9, 3), floats(4, 12, 3)] }]
  const outlineBuffers = [{ arrayStride: 8, attributes: [floats(0, 0, 2)] }]
  // Premultiplied, as Babylon's ALPHA_PREMULTIPLIED (webgl.ts): alpha adds up.
  const blend = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one' } }
  // Drawn where the stencil is not the reference: 0 when clipped (inside is
  // 255), else 1 (it is never 1: everywhere).
  const pipeline = (vertex: string, fragment: string, buffers: unknown[], compare: string, passOp: string, writeMask = 0xf) => {
    const stencil = { compare, passOp }
    return device.createRenderPipeline({
      layout, vertex: { module, entryPoint: vertex, buffers },
      fragment: { module, entryPoint: fragment, targets: [{ format, blend, writeMask }] },
      depthStencil: { format: 'stencil8', depthWriteEnabled: false, depthCompare: 'always', stencilFront: stencil, stencilBack: stencil },
      multisample: { count: samples },
    })
  }
  const imagePipeline = pipeline('quad', 'image', quadBuffers, 'not-equal', 'keep')
  const groundPipeline = pipeline('quad', 'ground', quadBuffers, 'not-equal', 'keep')
  const meshPipeline = pipeline('mesh', 'paint', meshBuffers, 'not-equal', 'keep')
  const invertPipeline = pipeline('outline', 'nothing', outlineBuffers, 'always', 'invert', 0)
  const zeroPipeline = pipeline('outline', 'nothing', outlineBuffers, 'always', 'zero', 0)
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' })

  const buffer = (usage: number, data: ArrayBufferView) => {
    const b = device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | BUFFER.COPY_DST })
    queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength)
    return b
  }
  const raw = (width: number, height: number, levels = 1, usage = 0) =>
    device.createTexture({ size: [width, height], format: 'rgba8unorm', mipLevelCount: levels, usage: TEXTURE.TEXTURE_BINDING | TEXTURE.COPY_DST | usage })
  const write = (gpu: GPU, x: number, y: number, width: number, height: number, pixels: Uint8Array, level = 0) =>
    queue.writeTexture({ texture: gpu, origin: [x, y], mipLevel: level }, pixels, { bytesPerRow: width * 4 }, [width, height])
  const none = raw(1, 1)
  const group = (textures: GPU[]) => device.createBindGroup({ layout: bindings, entries: [
    { binding: 0, resource: { buffer: uniforms, size: 96 } }, { binding: 1, resource: sampler },
    ...[0, 1, 2].map((k) => ({ binding: k + 2, resource: (textures[k] ?? none).createView() }))] })

  // A frame's uniforms and instances, written before its commands are submitted.
  const uniforms = device.createBuffer({ size: SLOT * SLOTS, usage: BUFFER.UNIFORM | BUFFER.COPY_DST })
  const slotData = new Float32Array(SLOT / 4 * SLOTS)
  let slots = 0, capacity = 0, used = 0
  let instances: GPU = null, instanceData = new Float32Array(0)
  const drawnFrom = new Set<GPU>() // textures this frame's commands so far read

  let encoder: GPU = null, pass: GPU = null, target: 'frame' | 'layer' = 'frame', clipped: { polygon: Float32Array; m: number[] } | null = null
  let view: [number, number] = [1, 1] // the frame, in view pixels
  let viewport = { x: 0, y: 0, width: 1, height: 1 } // on the canvas, in pixels
  // The frame's and the layer's targets (with a stencil; multisampled, resolved, if antialiased).
  type Target = { width: number; height: number; color: GPU; multisampled: GPU; stencil: GPU }
  let canvasTexture: GPU = null, frameTarget: Target | null = null, layerTarget: Target | null = null
  const attachments = (old: Target | null, width: number, height: number, color: GPU): Target => {
    if (old?.width === width && old.height === height) return { ...old, color }
    old?.multisampled?.destroy(); old?.stencil.destroy()
    const texture = (format: string) => device.createTexture({ size: [width, height], format, sampleCount: samples, usage: TEXTURE.RENDER_ATTACHMENT })
    return { width, height, color, multisampled: samples > 1 ? texture(format) : null, stencil: texture('stencil8') }
  }
  const open = (load: boolean) => {
    const t = target === 'frame' ? frameTarget! : layerTarget!
    const loadOp = load ? 'load' : 'clear'
    pass = encoder.beginRenderPass({
      colorAttachments: [{ view: (t.multisampled ?? t.color).createView(), resolveTarget: t.multisampled ? t.color.createView() : undefined,
        loadOp, storeOp: 'store', clearValue: target === 'frame' ? [0, 0, 0, 1] : [0, 0, 0, 0] }],
      depthStencilAttachment: { view: t.stencil.createView(), stencilLoadOp: loadOp, stencilStoreOp: 'store', stencilClearValue: 0 },
    })
    if (target === 'frame') pass.setViewport(viewport.x, viewport.y, viewport.width, viewport.height, 0, 1)
    pass.setStencilReference(clipped ? 0 : 1)
  }
  const submit = () => {
    pass.end()
    queue.writeBuffer(uniforms, 0, slotData.buffer, 0, slots * SLOT)
    if (used) queue.writeBuffer(instances, 0, instanceData.buffer, 0, used * QUAD_FLOATS * 4)
    queue.submit([encoder.finish()])
    slots = used = 0
    drawnFrom.clear()
  }
  const flush = () => {
    submit()
    encoder = device.createCommandEncoder()
    open(true)
  }
  // Room for a draw: a uniform slot and `count` instances (else the frame so far is submitted).
  const room = (count = 0) => {
    if (slots < SLOTS && used + count <= capacity) return
    if (encoder) flush()
    if (count <= capacity) return
    instances?.destroy()
    capacity = Math.max(4096, 2 ** Math.ceil(Math.log2(count)))
    instances = device.createBuffer({ size: capacity * QUAD_FLOATS * 4, usage: BUFFER.VERTEX | BUFFER.COPY_DST })
    instanceData = new Float32Array(capacity * QUAD_FLOATS)
  }
  const slot = (size?: { width: number; height: number }) => {
    room()
    const at = slots++ * SLOT / 4, u = slotData.subarray(at, at + SLOT / 4)
    u.fill(0)
    u.set(view)
    if (size) u.set([size.width, size.height], 2)
    return { u, offset: at * 4 }
  }
  const map = (u: Float32Array, m: ArrayLike<number>) => u.set([m[0], m[2], m[4], 0, m[1], m[3], m[5], 0], 4)
  // A slot and the quads' instances; the first's index.
  const quads = (data: Float32Array, count: number, size: { width: number; height: number }) => {
    room(count)
    instanceData.set(data.subarray(0, count * QUAD_FLOATS), used * QUAD_FLOATS)
    pass.setVertexBuffer(0, instances)
    return { ...slot(size), first: (used += count) - count }
  }
  // Bind groups of textures, by their ids, until one is released.
  let nextId = 1
  const groups = new Map<string, GPU>()
  const bound = (...textures: (GPUTex | null)[]) => {
    const key = textures.map((t) => t?.id ?? 0).join()
    let g = groups.get(key)
    if (!g) groups.set(key, (g = group(textures.map((t) => t?.gpu))))
    textures.forEach((t) => t && drawnFrom.add(t.gpu))
    return g
  }
  let layerTexture: GPUTex | null = null
  const polygons = new WeakMap<Float32Array, { buffer: GPU; count: number }>()

  return {
    canvas,
    maxTextureSize: device.limits.maxTextureDimension2D,
    texture(width, height) {
      return { width, height, gpu: raw(width, height), id: nextId++ } as GPUTex
    },
    upload(texture, x, y, width, height, pixels) {
      const { gpu } = texture as GPUTex
      if (encoder && drawnFrom.has(gpu)) flush()
      write(gpu, x, y, width, height, pixels)
    },
    release(texture) {
      const { gpu } = texture as GPUTex
      if (encoder && drawnFrom.has(gpu)) flush()
      gpu.destroy()
      groups.clear()
    },
    begin(frame, zoom, scale) {
      view = [frame[0] / scale, frame[1] / scale]
      canvasTexture = context.getCurrentTexture()
      frameTarget = attachments(frameTarget, canvasTexture.width, canvasTexture.height, canvasTexture)
      const [w, h] = [Math.round(frame[0] * zoom), Math.round(frame[1] * zoom)]
      viewport = { x: Math.floor((canvasTexture.width - w) / 2), y: Math.floor((canvasTexture.height - h) / 2), width: w, height: h }
      encoder = device.createCommandEncoder()
      target = 'frame'
      open(false)
      return true
    },
    draw(texture, data, count) {
      const { offset, first } = quads(data, count, texture)
      pass.setPipeline(imagePipeline)
      pass.setBindGroup(0, bound(texture as GPUTex), [offset])
      pass.draw(6, count, 0, first)
    },
    mesh(data) {
      const ramps = raw(RAMP, Math.max(1, data.paints))
      if (data.paints) write(ramps, 0, 0, RAMP, data.paints, data.ramps)
      const pictures = data.textures.map(({ width, height, pixels }) => {
        const levels = Math.floor(Math.log2(Math.max(width, height))) + 1, t = raw(width, height, levels)
        for (let level = 0; level < levels; level++, [width, height, pixels] = halve(width, height, pixels)) write(t, 0, 0, width, height, pixels, level)
        return t
      })
      return {
        frames: data.frames, rows: data.paints,
        vertices: buffer(BUFFER.VERTEX, data.vertices), indices: buffer(BUFFER.INDEX, data.indices),
        groups: [...pictures, null].map((p) => group([ramps, p])), // the last: no picture (texture -1)
      } satisfies GPUMesh
    },
    drawMesh(mesh, frame, m, tint) {
      const { frames, rows, vertices, indices, groups } = mesh as GPUMesh
      for (const run of frames[frame].runs) {
        const { u, offset } = slot()
        map(u, m)
        u.set(tint, 12)
        u.set([RAMP, rows], 20)
        pass.setPipeline(meshPipeline)
        pass.setBindGroup(0, groups.at(run.texture), [offset])
        pass.setVertexBuffer(0, vertices)
        pass.setIndexBuffer(indices, 'uint32')
        pass.drawIndexed(run.count, 1, run.first)
      }
    },
    // As webgl.ts: the polygon's triangles (its fan) invert the stencil, what
    // follows is drawn where it is not 0; at the end they zero it again.
    clip(polygon, m) {
      const fan = (pipeline: GPU) => {
        const { polygon, m } = clipped!
        let p = polygons.get(polygon)
        if (!p) {
          const n = polygon.length / 2, triangles = new Float32Array(Math.max(0, n - 2) * 6)
          for (let k = 1; k < n - 1; k++) triangles.set([polygon[0], polygon[1], polygon[2 * k], polygon[2 * k + 1], polygon[2 * k + 2], polygon[2 * k + 3]], (k - 1) * 6)
          polygons.set(polygon, (p = { buffer: buffer(BUFFER.VERTEX, triangles), count: triangles.length / 2 }))
        }
        const { u, offset } = slot()
        map(u, m)
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, bound(), [offset])
        pass.setVertexBuffer(0, p.buffer)
        if (p.count) pass.draw(p.count)
      }
      if (clipped) fan(zeroPipeline)
      clipped = polygon && { polygon, m: Array.from(m) }
      if (clipped) fan(invertPipeline)
      pass.setStencilReference(clipped ? 0 : 1)
    },
    layer(on) {
      pass.end()
      target = on ? 'layer' : 'frame'
      if (on) {
        const { width, height } = viewport
        if (layerTarget?.width !== width || layerTarget.height !== height) {
          layerTexture?.gpu.destroy()
          layerTexture = { width, height, gpu: raw(width, height, 1, TEXTURE.RENDER_ATTACHMENT), id: nextId++ }
          layerTarget = attachments(layerTarget, width, height, layerTexture.gpu)
          groups.clear()
        }
      }
      open(!on)
    },
    drawGround(texture, mask, quad, layered) {
      const { u, offset, first } = quads(quad, 1, texture)
      u.set([viewport.x, viewport.y, viewport.width, viewport.height], 16)
      u[22] = layered ? 1 : 0
      pass.setPipeline(groundPipeline)
      pass.setBindGroup(0, bound(texture as GPUTex, mask as GPUTex, layered ? layerTexture : null), [offset])
      pass.draw(6, 1, 0, first)
    },
    end() {
      submit()
      encoder = pass = null
    },
    dispose() { device.destroy() },
  }
}

/** The next mipmap level of premultiplied RGBA8 pixels: each 2 × 2 averaged. */
function halve(width: number, height: number, pixels: Uint8Array): [number, number, Uint8Array] {
  const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1), out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
    let sum = 0
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) sum += pixels[(Math.min(2 * y + dy, height - 1) * width + Math.min(2 * x + dx, width - 1)) * 4 + c]
    out[(y * w + x) * 4 + c] = (sum + 2) >> 2
  }
  return [w, h, out]
}
