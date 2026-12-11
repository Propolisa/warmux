// The world's vector art (docs/ARCHITECTURE.md "World art: SVG and meshes"):
// manifest.json lists the images that have a mesh, each a gzipped WXM1 file
// read here into what a backend draws. Fetched on first use; until a mesh
// is ready (or where there is none) the original image is drawn.

/** Vertex attributes, VERTEX_FLOATS each: x, y (image px); its paint's type, spread, ramp row, texture; a c e; b d f; fx fy fr. */
export const VERTEX_FLOATS = 15
/** Gradient ramps: a row of RAMP texels per paint (premultiplied RGBA8), its stops interpolated. */
export const RAMP = 256

export type MeshData = {
  /** Per frame (a sheet's grid cell, image px), its triangles in `indices`, in runs of one texture (-1: none). */
  frames: { box: [number, number, number, number]; runs: { first: number; count: number; texture: number }[] }[]
  vertices: Float32Array
  indices: Uint32Array
  /** paints × RAMP premultiplied RGBA8. */
  ramps: Uint8Array
  paints: number
  /** Picture fills: premultiplied RGBA8 pixels. */
  textures: { width: number; height: number; pixels: Uint8Array }[]
}

export class WorldArt {
  private manifest: Promise<Record<string, { mesh?: string }>>
  private meshes = new Map<string, MeshData | null>() // null: loading or none

  constructor(private base: URL) {
    this.manifest = fetch(new URL('manifest.json', base)).then((r) => (r.ok ? r.json() : {}), () => ({}))
  }

  /** The mesh of the image at `path` (under engine/data), once loaded; loads it on first call. */
  mesh(path: string): MeshData | null {
    if (!this.meshes.has(path)) {
      this.meshes.set(path, null)
      this.manifest.then(async (m) => {
        const file = m[path]?.mesh
        if (!file) return
        const r = await fetch(new URL(file, this.base))
        if (!r.ok || !r.body) return
        const data = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
        this.meshes.set(path, await parse(data))
      }).catch((e) => console.warn('[warmux] no art for', path, e))
    }
    return this.meshes.get(path) ?? null
  }
}

/** A WXM1 file's contents. */
export async function parse(buffer: ArrayBuffer): Promise<MeshData> {
  const { images, ...mesh } = read(buffer)
  return { ...mesh, textures: await Promise.all(images.map(decode)) }
}

/** A WXM1 file's contents, its pictures still WebP. */
export function read(buffer: ArrayBuffer): Omit<MeshData, 'textures'> & { images: Blob[] } {
  const view = new DataView(buffer)
  if (new TextDecoder().decode(new Uint8Array(buffer, 0, 4)) !== 'WXM1') throw new Error('not WXM1')
  const [frames, paints, stops, vertices, indices, textures] = [4, 8, 12, 16, 20, 24].map((o) => view.getUint32(o, true))
  let at = 28
  const align = () => (at = (at + 3) & ~3)
  const f32 = (n: number) => { const a = new Float32Array(buffer.slice(at, at + n * 4)); at += n * 4; return a }

  const frameList: MeshData['frames'] = []
  const ranges: [number, number][] = []
  for (let k = 0; k < frames; k++, at += 24) {
    ranges.push([view.getUint32(at, true), view.getUint32(at + 4, true)])
    frameList.push({ box: [0, 1, 2, 3].map((j) => view.getFloat32(at + 8 + j * 4, true)) as [number, number, number, number], runs: [] })
  }
  const paint = f32(paints * 16)
  const stopList: { offset: number; rgba: number[] }[] = []
  for (let k = 0; k < stops; k++, at += 8) stopList.push({ offset: view.getFloat32(at, true), rgba: [0, 1, 2, 3].map((j) => view.getUint8(at + 4 + j)) })
  const xy = f32(vertices * 2)
  const paintOf = new Uint16Array(buffer.slice(at, at + vertices * 2)); at += vertices * 2; align()
  const index = new Uint32Array(buffer.slice(at, at + indices * 4)); at += indices * 4
  const images: Blob[] = []
  for (let k = 0; k < textures; k++) {
    const n = view.getUint32(at, true)
    images.push(new Blob([buffer.slice(at + 4, at + 4 + n)], { type: 'image/webp' }))
    at += 4 + n; align()
  }

  const textureOf = (vertex: number) => (paint[paintOf[vertex] * 16] === 3 ? paint[paintOf[vertex] * 16 + 13] : -1)
  ranges.forEach(([first, count], k) => {
    const runs = frameList[k].runs
    for (let t = first; t < first + count; t += 3) {
      const texture = textureOf(index[t]), last = runs.at(-1)
      if (last?.texture === texture) last.count += 3
      else runs.push({ first: t, count: 3, texture })
    }
  })
  const out = new Float32Array(vertices * VERTEX_FLOATS)
  for (let v = 0; v < vertices; v++) {
    const p = paintOf[v] * 16, o = v * VERTEX_FLOATS
    out[o] = xy[v * 2]; out[o + 1] = xy[v * 2 + 1]
    out[o + 2] = paint[p]; out[o + 3] = paint[p + 1]; out[o + 4] = paintOf[v]; out[o + 5] = paint[p + 13]
    ;[4, 6, 8, 5, 7, 9, 10, 11, 12].forEach((j, k) => (out[o + 6 + k] = paint[p + j])) // a c e, b d f, fx fy fr
  }
  return { frames: frameList, vertices: out, indices: index, paints, ramps: ramps(paint, paints, stopList), images }
}

// Each paint's stops as a ramp row, interpolated in sRGB, premultiplied (as browsers draw SVG gradients).
function ramps(paint: Float32Array, paints: number, stops: { offset: number; rgba: number[] }[]) {
  const out = new Uint8Array(paints * RAMP * 4)
  for (let p = 0; p < paints; p++) {
    const own = stops.slice(paint[p * 16 + 2], paint[p * 16 + 2] + paint[p * 16 + 3])
    if (!own.length) continue
    const pre = own.map((s) => ({ offset: s.offset, c: [s.rgba[0] * s.rgba[3] / 255, s.rgba[1] * s.rgba[3] / 255, s.rgba[2] * s.rgba[3] / 255, s.rgba[3]] }))
    for (let x = 0; x < RAMP; x++) {
      const t = x / (RAMP - 1)
      let k = 0
      while (k < pre.length - 1 && pre[k + 1].offset < t) k++
      const a = pre[k], b = pre[Math.min(k + 1, pre.length - 1)]
      const w = b.offset > a.offset ? Math.min(1, Math.max(0, (t - a.offset) / (b.offset - a.offset))) : t >= b.offset ? 1 : 0
      for (let j = 0; j < 4; j++) out[(p * RAMP + x) * 4 + j] = Math.round(a.c[j] + (b.c[j] - a.c[j]) * w)
    }
  }
  return out
}

async function decode(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d')!
  context.drawImage(bitmap, 0, 0)
  // getImageData is straight alpha: premultiplied again for the GPU
  const pixels = new Uint8Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer)
  for (let o = 0; o < pixels.length; o += 4) {
    const a = pixels[o + 3]
    if (a < 255) for (let j = 0; j < 3; j++) pixels[o + j] = Math.round(pixels[o + j] * a / 255)
  }
  return { width: bitmap.width, height: bitmap.height, pixels }
}
