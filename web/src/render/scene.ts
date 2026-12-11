// The world as the engine records it (engine/src/web/scene.cpp: the record
// layout), drawn by a GPU backend. Small images go into atlas pages, large
// ones into a grid of textures of their own. Quads are drawn in the engine's
// order, one draw per run of quads on the same texture. An image whose vector
// art is ready (art.ts) is drawn as its mesh instead.
//
// The ground is a grid too, with a mask beside it: its pixels as first sent
// (the reference) are kept, and each cell the engine sends again is compared
// with them: pixels gone are dug, pixels halved darkened (the edge of a hole:
// map/tileitem.cpp), others put there (a girder) become the reference. The
// backend cuts the ground along the mask's smoothed edges. Where a circle
// dug (an explosion) explains them, the mask holds its distance from the
// circle's edges instead, so that the edges are round at any zoom. A generated
// ground's shapes (map/random_map.cpp) are drawn instead of its pixels, then
// cut the same way; those put there later are drawn over them.
import { QUAD_FLOATS, type Backend, type Mesh, type Texture } from './backend'
import { Shelves } from './atlas'
import type { WorldArt } from './art'

const FRAME = 1, TEXTURE = 2, RELEASE = 3, QUAD = 4, GROUND_SIZE = 5, GROUND_CELL = 6, GROUND = 7, GROUND_FILL = 8, GROUND_IMAGE = 9, GROUND_DIG = 10
const WORDS = 16 // per record
const CELL = 64 // the ground's cells (engine CELL_DIM)
const TILE = 1024 // textures of a grid
const PAGE = 2048, PAGES = 4 // atlas pages, at most
const LARGE = 512 // images over this size go into a grid

/** One frame's records in the engine's memory (Module.onScene). */
export type SceneList = { heap: Uint8Array; list: number; count: number }

/** A large image (or the ground) as textures of TILE × TILE pixels, row by row. */
type Grid = { width: number; height: number; columns: number; tiles: Texture[] }

type Image = {
  pixels: number; width: number; height: number; pitch: number; alpha: boolean; stale: boolean
  page: Texture | null; x: number; y: number // in the atlas
  grid: Grid | null // or large
  origin: { path: string; x: number; y: number } | null // the image file its pixels are from, and where
}
const image = (pixels: number, width: number, height: number, pitch: number, alpha: boolean, origin: Image['origin'] = null): Image =>
  ({ pixels, width, height, pitch, alpha, stale: true, page: null, x: 0, y: 0, grid: null, origin })

/**
 * A generated ground's shape: a polygon (its image's pixels; its bounding box)
 * filled with a colour (r, g, b, alpha), then an image tiled from the origin
 * (0: none), or an image at x, y.
 */
type Shape = { polygon: Float32Array; box: number[]; color: number[]; pattern: number } | { image: number; x: number; y: number }

/**
 * A ground's reference pixels (ARGB words) per cell, and which were put there
 * since it was loaded; kept across renderers (a new one is sent the ground as
 * it is now). `pristine`: the reference is the ground as loaded.
 */
export class GroundMemory {
  serial = -1
  pristine = false
  references = new Map<number, Uint32Array | null>() // null: empty
  put = new Map<number, Uint8Array>()
  reset(serial: number, pristine: boolean) { Object.assign(this, { serial, pristine }); this.references.clear(); this.put.clear() }
}

export class WorldScene {
  private white = image(0, 1, 1, 4, false) // plain colour quads (each renderer its own: its textures)
  private images = new Map<number, Image>([[0, this.white]])
  private pages: { texture: Texture; shelves: Shelves }[] = []
  private ground: Grid = { width: 0, height: 0, columns: 0, tiles: [] }
  private mask: Grid = { width: 0, height: 0, columns: 0, tiles: [] }
  private shapes: Shape[] = []
  private digs: number[][] = [] // circles dug: centre x, y, radius (to pixel centres), darkened border
  private origin = [0, 0] // of the shapes, in the ground
  private view = [0, 0] // the frame, in view pixels
  private sent = new Set<number>() // cells this renderer has
  private quads = new Float32Array(1024 * QUAD_FLOATS)
  private count = 0
  private batch: Texture | null = null
  private scratch = new Uint8Array(CELL * CELL * 4)
  private heap: Uint8Array = new Uint8Array(0)
  private meshes = new Map<string, Mesh>() // by image path

  /** The last frame's quads and draw calls. */
  readonly stats = { quads: 0, draws: 0 }

  constructor(private backend: Backend, private art: WorldArt | null = null, private memory = new GroundMemory()) {}

  /** Draws the frame; `zoom`: device pixels per frame pixel. */
  render({ heap, list, count }: SceneList, zoom: number) {
    this.heap = heap
    const i = new Int32Array(heap.buffer, list, count), f = new Float32Array(heap.buffer, list, count)
    let drawing = false
    this.stats.quads = this.stats.draws = 0
    for (let r = 0; r < count; r += WORDS) {
      switch (i[r]) {
        case FRAME:
          drawing = this.backend.begin([i[r + 1], i[r + 2]], zoom, f[r + 3] || 1)
          this.view = [i[r + 1] / (f[r + 3] || 1), i[r + 2] / (f[r + 3] || 1)]
          break
        case TEXTURE: this.announce(i[r + 1], i[r + 2], i[r + 3], i[r + 4], i[r + 5], i[r + 6] !== 0,
          i[r + 7] ? { path: this.string(i[r + 7]), x: i[r + 8], y: i[r + 9] } : null); break
        case RELEASE: this.release(i[r + 1]); break
        case GROUND_SIZE: this.resize(i[r + 1], i[r + 2], i[r + 3], i[r + 4] !== 0); this.origin = [i[r + 5], i[r + 6]]; break
        case GROUND_FILL: {
          const polygon = new Float32Array(heap.buffer.slice(i[r + 7], i[r + 7] + i[r + 6] * 8)), box = [Infinity, Infinity, -Infinity, -Infinity]
          polygon.forEach((v, k) => { box[k & 1] = Math.min(box[k & 1], v); box[2 + (k & 1)] = Math.max(box[2 + (k & 1)], v) })
          this.shapes.push({ polygon, box, color: [i[r + 2] / 255, i[r + 3] / 255, i[r + 4] / 255, i[r + 5] / 255], pattern: i[r + 1] })
          break
        }
        case GROUND_IMAGE: this.shapes.push({ image: i[r + 1], x: i[r + 2], y: i[r + 3] }); break
        case GROUND_DIG: this.digs.push([i[r + 1] + 0.5, i[r + 2] + 0.5, i[r + 3] + 0.5, i[r + 4]]); break
        case GROUND_CELL: this.cell(i[r + 1], i[r + 2], i[r + 3], i[r + 4]); break
        case QUAD: if (drawing) this.draw(i[r + 1], f, r + 2); break
        case GROUND: if (drawing) this.drawGround(i[r + 1], i[r + 2]); break
      }
    }
    if (drawing) { this.flush(); this.backend.end() }
  }

  dispose() { this.backend.dispose() }

  // Image `id`'s source rectangle, as the record's 14 floats from `at` say.
  private draw(id: number, f: Float32Array, at: number) {
    const image = this.images.get(id)
    if (!image || this.vector(image, f, at)) return
    this.load(image)
    if (image.grid) this.tiles(image.grid, f, at)
    else this.quad(image.page!, f, at, image.x, image.y)
  }

  // The ground at x, y: a generated one's shapes into the layer, then each
  // tile over it, cut by its mask.
  private drawGround(x: number, y: number) {
    const at = [x, y]
    this.flush()
    const layered = this.vectors()
    if (layered) {
      this.backend.layer(true)
      ;[x, y] = [x + this.origin[0], y + this.origin[1]]
      for (const shape of this.shapes) {
        if ('image' in shape) {
          const { width, height } = this.images.get(shape.image) ?? { width: 0, height: 0 }
          this.draw(shape.image, new Float32Array([0, 0, width, height, 1, 0, 0, 1, x + shape.x, y + shape.y, 1, 1, 1, 1]), 0)
          continue
        }
        this.fill(shape, x, y)
      }
      this.flush()
      this.backend.layer(false)
    }
    const quad = new Float32Array(QUAD_FLOATS)
    this.tiles(this.ground, new Float32Array([0, 0, this.ground.width, this.ground.height, 1, 0, 0, 1, ...at, 1, 1, 1, 1]), 0, (tile, part, t) => {
      instance(quad, 0, part, 0, 0, 0)
      this.backend.drawGround(tile, this.mask.tiles[t], quad, layered)
      this.stats.draws++
    })
  }

  // The shapes are drawn: remastered (with art), there are some, and the
  // reference is the ground as generated (else the holes made before it was
  // sent are not known).
  private vectors() { return !!this.art && this.shapes.length > 0 && this.memory.pristine }

  // A polygon of the shapes, its image at x, y: clipped to it, its colour
  // over the part of its box in view, then its pattern's tiles there (each an
  // image drawn as any other: its vector art, if it has some).
  private fill({ polygon, box, color, pattern }: Extract<Shape, { polygon: Float32Array }>, x: number, y: number) {
    const [left, top] = [Math.max(box[0], -x), Math.max(box[1], -y)]
    const [right, bottom] = [Math.min(box[2], this.view[0] - x), Math.min(box[3], this.view[1] - y)]
    if (left >= right || top >= bottom) return
    this.flush()
    this.backend.clip(polygon, [1, 0, 0, 1, x, y])
    if (color[3] > 0) this.draw(0, new Float32Array([0, 0, 1, 1, right - left, 0, 0, bottom - top, x + left, y + top, ...color]), 0)
    const tile = pattern && this.images.get(pattern)
    if (tile) {
      const { width: w, height: h } = tile
      for (let ty = Math.floor(top / h) * h; ty < bottom; ty += h)
        for (let tx = Math.floor(left / w) * w; tx < right; tx += w)
          this.draw(pattern, new Float32Array([0, 0, w, h, 1, 0, 0, 1, x + tx, y + ty, 1, 1, 1, 1]), 0)
    }
    this.flush()
    this.backend.clip(null, [])
  }

  // A quad of `texture`: the record's 14 floats from `at` (source x, y, width,
  // height, a, b, c, d, tx, ty, tint), the source moved by dx, dy in the texture.
  private quad(texture: Texture, f: Float32Array, at: number, dx: number, dy: number) {
    if (texture !== this.batch) { this.flush(); this.batch = texture }
    if ((this.count + 1) * QUAD_FLOATS > this.quads.length) {
      const grown = new Float32Array(this.quads.length * 2)
      grown.set(this.quads)
      this.quads = grown
    }
    instance(this.quads, this.count++ * QUAD_FLOATS, f, at, dx, dy)
  }

  // The quad's source drawn as its image's mesh frame, if there is one.
  private vector(image: Image, f: Float32Array, at: number): boolean {
    if (!image.origin || !this.art) return false
    const { path, x, y } = image.origin
    let mesh = this.meshes.get(path)
    if (!mesh) {
      const data = this.art.mesh(path)
      if (!data) return false
      this.meshes.set(path, (mesh = this.backend.mesh(data)))
    }
    const [sx, sy, sw, sh, a, b, c, d, tx, ty] = f.subarray(at, at + 10)
    const left = x + sx, top = y + sy
    const frame = mesh.frames.findIndex(({ box }) => Math.abs(box[0] - left) < 0.5 && Math.abs(box[1] - top) < 0.5 &&
      Math.abs(box[2] - left - sw) < 0.5 && Math.abs(box[3] - top - sh) < 0.5)
    if (frame < 0) return false
    this.flush()
    this.backend.drawMesh(mesh, frame, [a, b, c, d, tx - a * left - c * top, ty - b * left - d * top], f.subarray(at + 10, at + 14))
    this.stats.draws++
    return true
  }

  private string(pointer: number) {
    const end = this.heap.indexOf(0, pointer)
    return new TextDecoder().decode(this.heap.subarray(pointer, end))
  }

  private flush() {
    if (!this.count) return
    this.backend.draw(this.batch!, this.quads, this.count)
    this.stats.quads += this.count
    this.stats.draws++
    this.count = 0
  }

  // The source rectangle of a grid, one quad per tile it crosses (each placed
  // where the whole rectangle's map puts that part).
  private tiles(grid: Grid, f: Float32Array, at: number, each = (tile: Texture, part: Float32Array, _t: number) => this.quad(tile, part, 0, 0, 0)) {
    const [sx, sy, sw, sh, a, b, c, d, tx, ty] = f.subarray(at, at + 10)
    const part = f.slice(at, at + 14)
    grid.tiles.forEach((tile, t) => {
      const x0 = (t % grid.columns) * TILE, y0 = Math.floor(t / grid.columns) * TILE
      const left = Math.max(sx, x0), top = Math.max(sy, y0)
      const right = Math.min(sx + sw, x0 + tile.width), bottom = Math.min(sy + sh, y0 + tile.height)
      if (left >= right || top >= bottom) return
      const ox = left - sx, oy = top - sy
      part.set([left - x0, top - y0, right - left, bottom - top, a, b, c, d, tx + a * ox + c * oy, ty + b * ox + d * oy])
      each(tile, part, t)
    })
  }

  private announce(id: number, pixels: number, width: number, height: number, pitch: number, alpha: boolean, origin: Image['origin']) {
    const old = this.images.get(id)
    if (old && old.width === width && old.height === height) return void Object.assign(old, { pixels, pitch, alpha, origin, stale: true })
    if (old) this.release(id)
    this.images.set(id, image(pixels, width, height, pitch, alpha, origin))
  }

  private release(id: number) {
    const grid = this.images.get(id)?.grid
    if (grid) grid.tiles.forEach((t) => this.backend.release(t))
    this.images.delete(id)
  }

  // The image placed (in a grid, else in the atlas) and its pixels uploaded.
  // A full atlas is emptied (after the quads so far are drawn) and refilled as
  // images are drawn again.
  private load(image: Image) {
    if (!image.page && !image.grid) {
      if (image.width > LARGE || image.height > LARGE) image.grid = this.grid(image.width, image.height)
      else if (!this.pack(image)) {
        this.flush()
        for (const p of this.pages) p.shelves.reset()
        for (const other of this.images.values()) if (!other.grid) Object.assign(other, { page: null, stale: true })
        this.pack(image)
      }
    }
    if (!image.stale) return
    image.stale = false
    if (image === this.white) return this.backend.upload(image.page!, image.x, image.y, 1, 1, new Uint8Array([255, 255, 255, 255]))
    if (!image.grid) return this.backend.upload(image.page!, image.x, image.y, image.width, image.height, this.pixels(image, 0, 0, image.width, image.height))
    image.grid.tiles.forEach((tile, t) => {
      const x = (t % image.grid!.columns) * TILE, y = Math.floor(t / image.grid!.columns) * TILE
      this.backend.upload(tile, 0, 0, tile.width, tile.height, this.pixels(image, x, y, tile.width, tile.height))
    })
  }

  private pack(image: Image): boolean {
    for (const page of this.pages) {
      const at = page.shelves.place(image.width, image.height)
      if (!at) continue
      Object.assign(image, { page: page.texture, x: at[0], y: at[1] })
      return true
    }
    if (this.pages.length === PAGES) return false
    this.pages.push({ texture: this.backend.texture(PAGE, PAGE), shelves: new Shelves(PAGE) })
    return this.pack(image)
  }

  private grid(width: number, height: number, round = 1): Grid {
    const columns = Math.ceil(width / TILE), rows = Math.ceil(height / TILE), tiles: Texture[] = []
    const size = (n: number, i: number) => Math.min(TILE, Math.ceil((n - i * TILE) / round) * round)
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < columns; c++) tiles.push(this.backend.texture(size(width, c), size(height, r)))
    return { width, height, columns, tiles }
  }

  // Engine pixels (B, G, R, A rows `pitch` bytes apart, A unused without
  // alpha; in the heap, or `heap`) of a rectangle, tight, premultiplied,
  // opaque without alpha.
  private pixels({ pixels, pitch, alpha }: Pick<Image, 'pixels' | 'pitch' | 'alpha'>, x0: number, y0: number, width: number, height: number, heap = this.heap) {
    const size = width * height * 4
    if (this.scratch.length < size) this.scratch = new Uint8Array(size)
    const out = this.scratch.subarray(0, size)
    for (let y = 0, o = 0; y < height; y++) {
      for (let s = pixels + (y0 + y) * pitch + x0 * 4, end = s + width * 4; s < end; s += 4, o += 4) {
        const a = alpha ? heap[s + 3] : 255
        if (a === 255) { out[o] = heap[s]; out[o + 1] = heap[s + 1]; out[o + 2] = heap[s + 2] }
        else { out[o] = (heap[s] * a + 127) / 255; out[o + 1] = (heap[s + 1] * a + 127) / 255; out[o + 2] = (heap[s + 2] * a + 127) / 255 }
        out[o + 3] = a
      }
    }
    return out
  }

  // A ground (`serial`: which one; `pristine`: as loaded, nothing dug yet).
  private resize(width: number, height: number, serial: number, pristine: boolean) {
    ;[...this.ground.tiles, ...this.mask.tiles].forEach((t) => this.backend.release(t))
    this.ground = this.grid(width, height, CELL)
    this.mask = this.grid(width, height, CELL)
    this.shapes = []
    this.digs = []
    this.sent.clear()
    if (serial !== this.memory.serial) this.memory.reset(serial, pristine)
  }

  // A cell of the ground sent: compared with its reference (which it is, the
  // first time), its mask and pixels uploaded where they changed.
  private cell(x: number, y: number, pixels: number, pitch: number) {
    const t = Math.floor(y / TILE) * this.ground.columns + Math.floor(x / TILE), tile = this.ground.tiles[t]
    if (!tile || x % TILE + CELL > tile.width || y % TILE + CELL > tile.height) return
    const key = (y / CELL) * Math.ceil(this.ground.width / CELL) + x / CELL
    const live = new Uint32Array(CELL * CELL)
    if (pixels) for (let row = 0; row < CELL; row++) live.set(new Uint32Array(this.heap.buffer, pixels + row * pitch, CELL), row * CELL)
    const { references, put } = this.memory
    if (!references.has(key)) references.set(key, pixels ? live : null)
    const first = !this.sent.has(key)
    this.sent.add(key)
    let reference = references.get(key)!, own = put.get(key)
    const mask = new Uint8Array(CELL * CELL * 4) // dug, darkened, empty
    const digs = this.digs.filter(([cx, cy, r, b]) => cx + r + b + RAMP > x && cx - r - b - RAMP < x + CELL && cy + r + b + RAMP > y && cy - r - b - RAMP < y + CELL)
    let changed = first
    for (let p = 0; p < CELL * CELL; p++) {
      const now = live[p], was = reference ? reference[p] : 0
      if (!(now >>> 24)) mask[p * 4 + 2] = 255
      const halved = was >>> 24 && now !== was ? darkened(now, was) : 0, dug = !!(was >>> 24) && !(now >>> 24)
      if (now !== was && !dug && !halved && now >>> 24) { // put there
        if (!reference) references.set(key, (reference = new Uint32Array(CELL * CELL)))
        if (!own) put.set(key, (own = new Uint8Array(CELL * CELL)))
        reference[p] = now
        own[p] = 1
        changed = true
      }
      // the circles' fields (1 inside, 0.5 at the edge, a ramp RAMP pixels wide),
      // where they agree with the pixels, else the pixels' own values
      let inside = 0, rings = 0
      for (const [cx, cy, r, b] of digs) {
        const d = Math.hypot(x + p % CELL + 0.5 - cx, y + Math.floor(p / CELL) + 0.5 - cy)
        inside = Math.max(inside, ramp(r - d))
        rings += ramp(r + b - d)
      }
      mask[p * 4] = 255 * (dug ? (inside >= 0.5 ? inside : 1) : inside < 0.5 ? inside : 0)
      mask[p * 4 + 1] = 32 * Math.min(dug || Math.abs(rings - halved) < 0.5 ? rings : halved, HALVED)
    }
    this.backend.upload(this.mask.tiles[t], x % TILE, y % TILE, CELL, CELL, mask)
    if (!changed) return
    const shown = new Uint32Array(CELL * CELL) // the reference, or what was put on the shapes
    if (reference) for (let p = 0; p < CELL * CELL; p++) if (!this.vectors() || own?.[p]) shown[p] = reference[p]
    this.backend.upload(tile, x % TILE, y % TILE, CELL, CELL,
      this.pixels({ pixels: 0, pitch: CELL * 4, alpha: true }, 0, 0, CELL, CELL, new Uint8Array(shown.buffer)))
  }
}

// A quad's 16 floats at `out[q]` from a record's 14 at `f[at]`, its source moved by dx, dy.
function instance(out: Float32Array, q: number, f: Float32Array, at: number, dx: number, dy: number) {
  out[q] = f[at] + dx; out[q + 1] = f[at + 1] + dy
  for (let k = 2; k < 10; k++) out[q + k] = f[at + k]
  out[q + 10] = 1 // texels per image pixel
  for (let k = 12; k < 16; k++) out[q + k] = f[at + k - 2]
}

// Times a pixel's colour halved that the mask holds (32 each).
const HALVED = 7

// Distance (pixels, positive inside) to a 0-1 ramp, 0.5 at the edge.
const RAMP = 4
const ramp = (distance: number) => Math.min(1, Math.max(0, 0.5 + distance / RAMP))

// How many times `was` was darkened (its colour halved: TileItem::Darken) into `now`, if it was.
function darkened(now: number, was: number) {
  for (let k = 1; k <= 8; k++) if ((was = (((was >>> 1) & 0x7f7f7f) | (was & 0xff000000)) >>> 0) === now) return k
  return 0
}
