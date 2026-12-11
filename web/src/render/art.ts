// The world's vector art (docs/ARCHITECTURE.md "World art: SVG and meshes"):
// manifest.json lists the images that have a mesh, each a gzipped WXM1 file
// read here into what a backend draws. Fetched on first use and read in a
// worker (art-worker.ts); until a mesh is ready (or where there is none) the
// original image is drawn.

/**
 * Vertex attributes, VERTEX_FLOATS each: x, y (image px); its paint's type,
 * spread, ramp row, texture; a c e; b d f; fx fy fr. Once read (`parse`), a
 * picture's texture and focal point are where it is in the mesh's atlas: x; y, width, height.
 */
export const VERTEX_FLOATS = 15
/** Gradient ramps: a row of RAMP texels per paint (premultiplied RGBA8), its stops interpolated. */
export const RAMP = 256

export type MeshData = {
  /** Per frame (a sheet's grid cell, image px), its triangles in `indices` in paint order, in runs;
   * a run with `uses` is a motif's, drawn at each (a b c d e f: motif → image px). */
  frames: { box: [number, number, number, number]; runs: Run[] }[]
  vertices: Float32Array
  indices: Uint32Array
  /** paints × RAMP premultiplied RGBA8. */
  ramps: Uint8Array
  paints: number
  /** Picture fills, in one atlas: premultiplied RGBA8 pixels (null: none). */
  pictures: { width: number; height: number; pixels: Uint8Array } | null
}

export type Run = { first: number; count: number; uses?: Float32Array }

export class WorldArt {
  private manifest: Promise<Record<string, { mesh?: string }>>
  private meshes = new Map<string, MeshData | null>() // null: loading or none
  private worker: Worker | null = null // where they are read (art-worker.ts), if it can be
  private asked = new Map<number, (mesh: MeshData | null) => void>()
  private asking = 0

  constructor(private base: URL) {
    this.manifest = fetch(new URL('manifest.json', base)).then((r) => (r.ok ? r.json() : {}), () => ({}))
    try {
      this.worker = new Worker(new URL('./art-worker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (e: MessageEvent<{ id: number; mesh: MeshData | null }>) => { this.asked.get(e.data.id)?.(e.data.mesh); this.asked.delete(e.data.id) }
      this.worker.onerror = () => { this.worker = null; for (const done of this.asked.values()) done(null); this.asked.clear() }
    } catch { this.worker = null }
  }

  /** The mesh of the image at `path` (under engine/data), once loaded; loads it on first call (`flat`: flattened). */
  mesh(path: string, flat = false): MeshData | null {
    if (!this.meshes.has(path)) {
      this.meshes.set(path, null)
      this.manifest.then(async (m) => {
        const file = m[path]?.mesh
        if (!file) return
        const url = new URL(file, this.base).href
        const mesh = this.worker ? await this.ask(url, flat) : null
        this.meshes.set(path, mesh ?? (await load(url, flat))) // (no worker, or it failed: here)
      }).catch((e) => console.warn('[warmux] no art for', path, e))
    }
    return this.meshes.get(path) ?? null
  }

  private ask(url: string, flat: boolean) {
    const id = this.asking++
    return new Promise<MeshData | null>((done) => { this.asked.set(id, done); this.worker!.postMessage({ id, url, flat }) })
  }
}

/** A mesh file (gzipped WXM1) fetched and read, `flat`: flattened. */
export async function load(url: string, flat: boolean): Promise<MeshData> {
  const r = await fetch(url)
  if (!r.ok || !r.body) throw new Error(`${r.status}`)
  const mesh = await parse(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  return flat ? flatten(mesh) : mesh
}

/** A WXM1 file's contents. */
export async function parse(buffer: ArrayBuffer): Promise<MeshData> {
  const { images, ...mesh } = read(buffer)
  return { ...mesh, pictures: atlas(await Promise.all(images.map(decode)), mesh.vertices) }
}

/** A WXM1 file's contents, its pictures still WebP. */
export function read(buffer: ArrayBuffer): Omit<MeshData, 'pictures'> & { images: Blob[] } {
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

  // Extension blocks: tag, version, length. INST 1: motifs (index ranges) drawn
  // at frames' paint-order slots, each through its matrix.
  const motifs: [number, number][] = [], instances: { frame: number; motif: number; at: number; m: number[] }[] = []
  while (at + 12 <= buffer.byteLength) {
    const [tag, version, length] = [new TextDecoder().decode(new Uint8Array(buffer, at, 4)), view.getUint32(at + 4, true), view.getUint32(at + 8, true)]
    let b = at + 12
    if (tag === 'INST' && version === 1) {
      const m = view.getUint32(b, true), n = view.getUint32(b + 4, true)
      b += 8
      for (let k = 0; k < m; k++, b += 24) motifs.push([view.getUint32(b, true), view.getUint32(b + 4, true)])
      for (let k = 0; k < n; k++, b += 36)
        instances.push({ frame: view.getUint32(b, true), motif: view.getUint32(b + 4, true), at: view.getUint32(b + 8, true),
          m: [0, 1, 2, 3, 4, 5].map((j) => view.getFloat32(b + 12 + j * 4, true)) })
    }
    at += 12 + length; align()
  }

  const split = (runs: Run[], first: number, count: number) => {
    const last = runs.at(-1)
    if (!count) return
    if (last && !last.uses && last.first + last.count === first) last.count += count
    else runs.push({ first, count })
  }
  ranges.forEach(([first, count], k) => {
    const runs = frameList[k].runs, own = instances.filter((i) => i.frame === k)
    let done = 0
    for (let j = 0; j < own.length; ) {
      split(runs, first + done, own[j].at - done)
      done = own[j].at
      // the next instances of the same motif at the same slot: one run of uses
      let e = j + 1
      while (e < own.length && own[e].motif === own[j].motif && own[e].at === own[j].at) e++
      const uses = Float32Array.from(own.slice(j, e).flatMap((i) => i.m))
      const motif: Run[] = []
      split(motif, ...motifs[own[j].motif])
      runs.push(...motif.map((r) => ({ ...r, uses })))
      j = e
    }
    split(runs, first + done, count - done)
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

/**
 * The mesh with its motifs' uses drawn out: each use's triangles copied, moved
 * into place (their paints still in motif space), in the order they are drawn.
 * Many uses between a frame's own triangles are many draws; drawn out, a
 * frame is one.
 */
export function flatten(data: MeshData): MeshData {
  const v = data.vertices, n = v.length / VERTEX_FLOATS, from = data.indices
  // each use of a run: its vertices copied once (`seen`: the use that last copied a vertex, `as`: its copy)
  const seen = new Int32Array(n).fill(-1), as = new Uint32Array(n)
  let copies = 0, triangles = 0, use = 0
  for (const { runs } of data.frames)
    for (const run of runs) {
      const uses = run.uses ? run.uses.length / 6 : 1
      triangles += run.count * uses
      if (run.uses) for (let u = 0; u < uses; u++, use++) for (let t = run.first; t < run.first + run.count; t++) if (seen[from[t]] !== use) { seen[from[t]] = use; copies++ }
    }
  const vertices = new Float32Array(v.length + copies * VERTEX_FLOATS), indices = new Uint32Array(triangles)
  vertices.set(v)
  seen.fill(-1)
  let count = n, at = 0
  use = 0
  const frames = data.frames.map(({ box, runs }) => {
    const first = at
    for (const run of runs) {
      if (!run.uses) { indices.set(from.subarray(run.first, run.first + run.count), at); at += run.count; continue }
      for (let u = 0; u < run.uses.length; u += 6, use++) {
        const [a, b, c, d, e, f] = run.uses.subarray(u, u + 6), det = a * d - b * c || 1
        const [ia, ib, ic, id, ie, iff] = [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
        for (let t = run.first; t < run.first + run.count; t++) {
          const k = from[t]
          if (seen[k] !== use) {
            seen[k] = use
            as[k] = count
            const o = count++ * VERTEX_FLOATS
            vertices.set(v.subarray(k * VERTEX_FLOATS, (k + 1) * VERTEX_FLOATS), o)
            const x = vertices[o], y = vertices[o + 1]
            vertices[o] = a * x + c * y + e; vertices[o + 1] = b * x + d * y + f
            // its paint in motif space: u = U · (x, y, 1) becomes U · use⁻¹ (alike v)
            for (const r of [o + 6, o + 9]) {
              const [pa, pc, pe] = [vertices[r], vertices[r + 1], vertices[r + 2]]
              vertices[r] = pa * ia + pc * ib; vertices[r + 1] = pa * ic + pc * id; vertices[r + 2] = pa * ie + pc * iff + pe
            }
          }
          indices[at++] = as[k]
        }
      }
    }
    return { box, runs: [{ first, count: at - first }] }
  })
  return { ...data, frames, vertices, indices }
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

// The pictures in one texture (each with a border of its edge's pixels, for
// filtering), their vertices told where: texture and focal point (unused by
// a picture) become x; y, width, height in it. Packed tallest first in rows,
// of the width (a few, from the widest picture's and their area's square's) least in all.
const BORDER = 4
function atlas(pictures: { width: number; height: number; pixels: Uint8Array }[], vertices: Float32Array) {
  if (!pictures.length) return null
  const boxes = pictures.map(({ width, height }) => [width + 2 * BORDER, height + 2 * BORDER])
  const widest = Math.max(...boxes.map(([w]) => w)), square = Math.sqrt(boxes.reduce((a, [w, h]) => a + w * h, 0))
  const order = boxes.map((_, k) => k).sort((a, b) => boxes[b][1] - boxes[a][1])
  const pack = (stride: number) => {
    const places: [number, number][] = []
    let x = stride, y = 0, shelf = 0
    for (const k of order) {
      if (x + boxes[k][0] > stride) { y += shelf; x = 0; shelf = boxes[k][1] }
      places[k] = [x, y]
      x += boxes[k][0]
    }
    return { stride, rows: y + shelf, places }
  }
  const { stride, rows, places } = [1, 1.25, 1.5, 2].flatMap((f) => [widest, square].map((w) => pack(Math.max(widest, Math.ceil(w * f)))))
    .reduce((a, b) => (b.stride * b.rows < a.stride * a.rows ? b : a))
  const pixels = new Uint8Array(stride * rows * 4), words = new Uint32Array(pixels.buffer)
  pictures.forEach(({ width, height, pixels: own }, k) => {
    const from = new Uint32Array(own.buffer, own.byteOffset, width * height), [x0, y0] = places[k]
    for (let y = -BORDER; y < height + BORDER; y++) {
      const sy = Math.min(height - 1, Math.max(0, y)), row = (y0 + BORDER + y) * stride + x0 + BORDER
      for (let x = -BORDER; x < width + BORDER; x++) words[row + x] = from[sy * width + Math.min(width - 1, Math.max(0, x))]
    }
  })
  for (let o = 0; o < vertices.length; o += VERTEX_FLOATS) {
    if (vertices[o + 2] !== 3) continue
    const k = vertices[o + 5], [x, y] = places[k] ?? [0, 0]
    vertices[o + 5] = x + BORDER
    vertices.set([y + BORDER, pictures[k]?.width ?? 1, pictures[k]?.height ?? 1], o + 12)
  }
  return { width: stride, height: rows, pixels }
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
