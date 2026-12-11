// The vector art next to the originals, for web/src/render/art.test.ts: the
// images of engine/data with a mesh in web/public/hd/world (when made).
import fs from 'node:fs'
import zlib from 'node:zlib'

const root = new URL('../../', import.meta.url).pathname
const world = `${root}web/public/hd/world/`
const manifest = fs.existsSync(`${world}manifest.json`) ? JSON.parse(fs.readFileSync(`${world}manifest.json`, 'utf8')) : {}

// The alpha of a PNG (any bit depth and colour type, not interlaced).
function alpha(file) {
  const png = fs.readFileSync(file)
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), depth = png[24], type = png[25]
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  const bytes = Math.max(1, (depth * channels) >> 3), stride = Math.ceil((width * depth * channels) / 8)
  const chunks = []
  let trns = null
  for (let o = 8; o < png.length; ) {
    const n = png.readUInt32BE(o), kind = png.toString('latin1', o + 4, o + 8)
    if (kind === 'IDAT') chunks.push(png.subarray(o + 8, o + 8 + n))
    if (kind === 'tRNS') trns = png.subarray(o + 8, o + 8 + n)
    o += 12 + n
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks)), rows = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= bytes ? rows[y * stride + x - bytes] : 0, b = y ? rows[(y - 1) * stride + x] : 0
      const c = x >= bytes && y ? rows[(y - 1) * stride + x - bytes] : 0
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      rows[y * stride + x] = line[x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]
    }
  }
  // Sample `k` (of `channels`) of pixel (x, y), at the image's depth
  const sample = (x, y, k) => {
    if (depth === 8) return rows[y * stride + x * channels + k]
    if (depth === 16) return rows[y * stride + (x * channels + k) * 2]
    const bit = x * depth
    return (rows[y * stride + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)
  }
  const at = (x, y) => {
    if (type === 4 || type === 6) return sample(x, y, channels - 1)
    if (type === 3) { const i = sample(x, y, 0); return trns && i < trns.length ? trns[i] : 255 }
    return 255
  }
  return { width, height, at }
}

/** The images under `prefix` with a mesh: their path, mesh file (gunzipped) and original alpha. */
export function withArt(prefix) {
  return Object.entries(manifest).filter(([path, e]) => path.startsWith(prefix) && e.mesh && fs.existsSync(`${root}engine/data/${path}`))
    .map(([path, e]) => {
      const data = zlib.gunzipSync(fs.readFileSync(world + e.mesh))
      return { path, mesh: data.buffer.slice(data.byteOffset, data.byteOffset + data.length), alpha: alpha(`${root}engine/data/${path}`) }
    })
}

