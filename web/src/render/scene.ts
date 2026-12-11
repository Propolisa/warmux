// The world as the engine records it (engine/src/web/scene.cpp: the record
// layout), drawn by a GPU backend. Small images go into atlas pages, large
// ones into a grid of textures of their own; so does the ground, which the
// engine's dirty cells keep up to date. Quads are drawn in the engine's order,
// one draw per run of quads on the same texture.
import { QUAD_FLOATS, type Backend, type Texture } from './backend'
import { Shelves } from './atlas'

const FRAME = 1, TEXTURE = 2, RELEASE = 3, QUAD = 4, GROUND_SIZE = 5, GROUND_CELL = 6, GROUND = 7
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
}
const image = (pixels: number, width: number, height: number, pitch: number, alpha: boolean): Image =>
  ({ pixels, width, height, pitch, alpha, stale: true, page: null, x: 0, y: 0, grid: null })
const WHITE = image(0, 1, 1, 4, false) // plain colour quads

export class WorldScene {
  private images = new Map<number, Image>([[0, WHITE]])
  private pages: { texture: Texture; shelves: Shelves }[] = []
  private ground: Grid = { width: 0, height: 0, columns: 0, tiles: [] }
  private quads = new Float32Array(1024 * QUAD_FLOATS)
  private count = 0
  private batch: Texture | null = null
  private scratch = new Uint8Array(CELL * CELL * 4)
  private heap: Uint8Array = new Uint8Array(0)

  /** The last frame's quads and draw calls. */
  readonly stats = { quads: 0, draws: 0 }

  constructor(private backend: Backend) {}

  /** Draws the frame; `zoom`: device pixels per frame pixel. */
  render({ heap, list, count }: SceneList, zoom: number) {
    this.heap = heap
    const i = new Int32Array(heap.buffer, list, count), f = new Float32Array(heap.buffer, list, count)
    let drawing = false
    this.stats.quads = this.stats.draws = 0
    for (let r = 0; r < count; r += WORDS) {
      switch (i[r]) {
        case FRAME: drawing = this.backend.begin([i[r + 1], i[r + 2]], zoom); break
        case TEXTURE: this.announce(i[r + 1], i[r + 2], i[r + 3], i[r + 4], i[r + 5], i[r + 6] !== 0); break
        case RELEASE: this.release(i[r + 1]); break
        case GROUND_SIZE: this.resize(i[r + 1], i[r + 2]); break
        case GROUND_CELL: this.cell(i[r + 1], i[r + 2], i[r + 3], i[r + 4]); break
        case QUAD: {
          const image = this.images.get(i[r + 1])
          if (!drawing || !image) break
          this.load(image)
          if (image.grid) this.tiles(image.grid, f, r + 2)
          else this.quad(image.page!, f, r + 2, image.x, image.y)
          break
        }
        case GROUND:
          if (drawing) this.tiles(this.ground, new Float32Array([0, 0, this.ground.width, this.ground.height, 1, 0, 0, 1, i[r + 1], i[r + 2], 1, 1, 1, 1]), 0)
          break
      }
    }
    if (drawing) { this.flush(); this.backend.end() }
  }

  dispose() { this.backend.dispose() }

  // A quad of `texture`: the record's 14 floats from `at` (source x, y, width,
  // height, a, b, c, d, tx, ty, tint), the source moved by dx, dy in the texture.
  private quad(texture: Texture, f: Float32Array, at: number, dx: number, dy: number) {
    if (texture !== this.batch) { this.flush(); this.batch = texture }
    if ((this.count + 1) * QUAD_FLOATS > this.quads.length) {
      const grown = new Float32Array(this.quads.length * 2)
      grown.set(this.quads)
      this.quads = grown
    }
    const q = this.count++ * QUAD_FLOATS, out = this.quads
    out[q] = f[at] + dx; out[q + 1] = f[at + 1] + dy
    for (let k = 2; k < 10; k++) out[q + k] = f[at + k]
    out[q + 10] = 1 // texels per image pixel
    for (let k = 12; k < 16; k++) out[q + k] = f[at + k - 2]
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
  private tiles(grid: Grid, f: Float32Array, at: number) {
    const [sx, sy, sw, sh, a, b, c, d, tx, ty] = f.subarray(at, at + 10)
    const part = f.slice(at, at + 14)
    grid.tiles.forEach((tile, t) => {
      const x0 = (t % grid.columns) * TILE, y0 = Math.floor(t / grid.columns) * TILE
      const left = Math.max(sx, x0), top = Math.max(sy, y0)
      const right = Math.min(sx + sw, x0 + tile.width), bottom = Math.min(sy + sh, y0 + tile.height)
      if (left >= right || top >= bottom) return
      const ox = left - sx, oy = top - sy
      part.set([left - x0, top - y0, right - left, bottom - top, a, b, c, d, tx + a * ox + c * oy, ty + b * ox + d * oy])
      this.quad(tile, part, 0, 0, 0)
    })
  }

  private announce(id: number, pixels: number, width: number, height: number, pitch: number, alpha: boolean) {
    const old = this.images.get(id)
    if (old && old.width === width && old.height === height) return void Object.assign(old, { pixels, pitch, alpha, stale: true })
    if (old) this.release(id)
    this.images.set(id, image(pixels, width, height, pitch, alpha))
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
    if (image === WHITE) return this.backend.upload(image.page!, image.x, image.y, 1, 1, new Uint8Array([255, 255, 255, 255]))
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
  // alpha) of a rectangle, tight, premultiplied, opaque without alpha.
  private pixels({ pixels, pitch, alpha }: Pick<Image, 'pixels' | 'pitch' | 'alpha'>, x0: number, y0: number, width: number, height: number) {
    const size = width * height * 4
    if (this.scratch.length < size) this.scratch = new Uint8Array(size)
    const out = this.scratch.subarray(0, size), heap = this.heap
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

  private resize(width: number, height: number) {
    this.ground.tiles.forEach((t) => this.backend.release(t))
    this.ground = this.grid(width, height, CELL)
  }

  private cell(x: number, y: number, pixels: number, pitch: number) {
    const tile = this.ground.tiles[Math.floor(y / TILE) * this.ground.columns + Math.floor(x / TILE)]
    if (!tile || x % TILE + CELL > tile.width || y % TILE + CELL > tile.height) return
    this.backend.upload(tile, x % TILE, y % TILE, CELL, CELL,
      pixels ? this.pixels({ pixels, pitch, alpha: true }, 0, 0, CELL, CELL) : this.scratch.fill(0, 0, CELL * CELL * 4).subarray(0, CELL * CELL * 4))
  }
}
