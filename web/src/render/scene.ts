// The world as the engine records it (engine/src/web/scene.cpp: the record
// layout), drawn by a GPU backend as a 2.5D scene (layers.ts): each draw in
// its layer, in the engine's order there. Small images go into atlas pages,
// large ones into a grid of textures of their own. Quads are drawn one draw
// per run of quads on the same texture in a layer. An image whose vector art
// is ready (art.ts) is drawn as its mesh instead.
//
// The ground is a grid too, with a mask beside it: its pixels as first sent
// (the reference) are kept, and each cell the engine sends again is compared
// with them: pixels gone are dug, pixels halved darkened (the edge of a hole:
// map/tileitem.cpp), others put there (a girder) become the reference. The
// backend cuts the ground along the mask's smoothed edges. Where a circle
// dug (an explosion) explains them, the mask holds its distance from the
// circle's edges instead, so that the edges are round at any zoom. A generated
// ground's shapes (map/random_map.cpp) are drawn instead of its pixels (into
// the ground's layer: its polygons triangulated, each in front of those
// before, its texture's tiles drawn where it is the one in front), then cut
// the same way; those put there later are drawn over them. A map's ground
// whose image has vector art is drawn alike: its mesh into the ground's layer,
// once ready, under the pixels put there since, cut by the mask.
import earcut from 'earcut'
import { DEPTHS, MESH_FLOATS, QUAD_FLOATS, type Backend, type Polygons, type Mesh, type Placement, type Texture } from './backend'
import { Shelves } from './atlas'
import type { WorldArt } from './art'
import { compose, depth, LAYER_WATER, look, order, readLayer, SCREEN, STEPS, type Draw, type Effect, type Layer } from './layers'

const FRAME = 1, TEXTURE = 2, RELEASE = 3, QUAD = 4, GROUND_SIZE = 5, GROUND_CELL = 6, GROUND = 7, GROUND_FILL = 8, GROUND_IMAGE = 9, GROUND_DIG = 10, LAYER = 11
const WORDS = 16 // per record
const CELL = 64 // the ground's cells (engine CELL_DIM)
const TILE = 1024 // textures of a grid
/** The ground's mesh drawn from SHARP[0] device pixels an image pixel up, kept down to SHARP[1] (no flipping between). */
const SHARP = [1.05, 0.95]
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
 * A generated ground's shape: a polygon (its image's pixels; its bounding box,
 * its triangles) filled with a colour (r, g, b, alpha), then an image tiled
 * from the origin (0: none), or an image at x, y.
 */
type Shape = { polygon: Float32Array; triangles: Float32Array; box: number[]; color: number[]; pattern: number } | { image: number; x: number; y: number }

/** A draw of the frame, to be issued in order: in the ground's layer (`shapes`: how, by its z there). */
type Pending = Draw & { shapes: Placement['shapes'] | null; issue: (p: Placement) => void }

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
  private polygons: Polygons | null = null // the shapes' polygons, on the GPU
  private z = 0 // of the instances written (backend.ts DEPTHS)
  private digs: number[][] = [] // circles dug: centre x, y, radius (to pixel centres), darkened border
  private origin = [0, 0] // of the shapes, in the ground
  private groundImage = '' // the ground's image file (under engine/data), if known
  private painted = false // the ground's image drawn as its mesh (its cells show only what was put there since)
  private view = [0, 0] // the frame, in view pixels
  private sharp = true // the ground's mesh worth drawing: over a device pixel an image pixel (hysteresis: SHARP)
  private sent = new Set<number>() // cells this renderer has
  private quads = new Float32Array(1024 * QUAD_FLOATS)
  private count = 0
  // The draw being batched: quads of a texture, or instances of a mesh's frame (in `quads` alike).
  private batch: { texture: Texture } | { mesh: Mesh; frame: number } | null = null
  private batchOpaque = true
  private draws: Pending[] = []
  private layer: Layer = SCREEN
  private step = 0 // of the draws in the layer
  private marking: Pending['shapes'] = null // drawing into the ground's layer: how
  private lost = false // the atlas was emptied: this frame's draws point at what is no longer there
  private scratch = new Uint8Array(CELL * CELL * 4)
  private heap: Uint8Array = new Uint8Array(0)
  private meshes = new Map<string, Mesh>() // by image path
  private cells = new WeakMap<Mesh, Map<string, number>>() // its frames, by grid cell

  /** The last frame's quads and draws. */
  readonly stats = { quads: 0, draws: 0 }

  /** `effect`: how the layers look (layers.ts EFFECTS), none by default. */
  constructor(private backend: Backend, private art: WorldArt | null = null, private memory = new GroundMemory(), private effect: Effect | null = null) {}

  /** Draws the frame; `zoom`: device pixels per frame pixel. */
  render({ heap, list, count }: SceneList, zoom: number) {
    this.heap = heap
    const i = new Int32Array(heap.buffer, list, count), f = new Float32Array(heap.buffer, list, count)
    let drawing = false, water = Infinity, ground: number[] | null = null // (the water's top, in the view's pixels; the ground's layer)
    this.stats.quads = this.stats.draws = 0
    Object.assign(this, { draws: [], layer: SCREEN, step: 0, lost: false })
    for (let r = 0; r < count; r += WORDS) {
      switch (i[r]) {
        case FRAME:
          drawing = this.backend.begin([i[r + 1], i[r + 2]], zoom, f[r + 3] || 1)
          this.view = [i[r + 1] / (f[r + 3] || 1), i[r + 2] / (f[r + 3] || 1)]
          this.sharp = zoom * (f[r + 3] || 1) > (this.sharp ? SHARP[1] : SHARP[0])
          break
        case TEXTURE: this.announce(i[r + 1], i[r + 2], i[r + 3], i[r + 4], i[r + 5], i[r + 6] !== 0,
          i[r + 7] ? { path: this.string(i[r + 7]), x: i[r + 8], y: i[r + 9] } : null); break
        case RELEASE: this.release(i[r + 1]); break
        case GROUND_SIZE:
          this.resize(i[r + 1], i[r + 2], i[r + 3], i[r + 4] !== 0); this.origin = [i[r + 5], i[r + 6]]
          this.groundImage = i[r + 7] ? this.string(i[r + 7]) : ''
          this.backend.layer3d?.ground(i[r + 3], i[r + 1], i[r + 2], i[r + 5], i[r + 6])
          break
        case GROUND_FILL: {
          const polygon = new Float32Array(heap.buffer.slice(i[r + 7], i[r + 7] + i[r + 6] * 8)), box = [Infinity, Infinity, -Infinity, -Infinity]
          polygon.forEach((v, k) => { box[k & 1] = Math.min(box[k & 1], v); box[2 + (k & 1)] = Math.max(box[2 + (k & 1)], v) })
          this.shapes.push({ polygon, triangles: triangulate(polygon, this.origin), box, color: [i[r + 2] / 255, i[r + 3] / 255, i[r + 4] / 255, i[r + 5] / 255], pattern: i[r + 1] })
          break
        }
        case GROUND_IMAGE: {
          this.shapes.push({ image: i[r + 1], x: i[r + 2], y: i[r + 3] })
          const merged = this.images.get(i[r + 1])
          if (merged) this.backend.layer3d?.merged(i[r + 2], i[r + 3], merged.width, merged.height)
          break
        }
        case GROUND_DIG: {
          const dig = [i[r + 1] + 0.5, i[r + 2] + 0.5, i[r + 3] + 0.5, i[r + 4]] as const
          this.digs.push([...dig])
          this.backend.layer3d?.dig(...dig)
          break
        }
        case GROUND_CELL: this.cell(i[r + 1], i[r + 2], i[r + 3], i[r + 4]); break
        case LAYER: this.flush(); this.layer = readLayer(i, f, r); this.step = 0; break
        case QUAD:
          if (!drawing) break
          if (this.layer.id === LAYER_WATER) { const m = this.layer.m; water = Math.min(water, m[1] * f[r + 10] + m[3] * f[r + 11] + m[5]) } // (its waves' tops)
          this.draw(i[r + 1], f, r + 2)
          break
        // The ground's 3D parts (if ready), in front of its 2D ground: of that, only what the parts do not
        // cover, the images merged into it (trees, chests: the engine's to stand on)
        case GROUND: ground = this.layer.m; if (drawing) this.drawGround(!!this.backend.layer3d?.draw(this.layer.m, depth(this.layer.z, STEPS - 1))); break
      }
    }
    if (!drawing) return
    if (water < Infinity && ground) this.backend.layer3d?.water((water - ground[5]) / ground[3]) // (in the ground's pixels)
    this.flush()
    if (this.lost) return // drawn next frame
    // The ground's layer in the engine's order; the scene's draws in theirs (layers.ts).
    // (the ground's layer's draws all at its depth: their z there orders them)
    const placement = (d: Pending, k: number): Placement => ({ depth: depth(d.layer.z, d.shapes ? 0 : d.step), m: d.layer.m, look: look(d.layer, this.effect),
      order: k, opaque: d.opaque && (!d.shapes || d.shapes === 'write'), front: d.layer.front, screen: d.layer.screen, ...(d.shapes ? { shapes: d.shapes } : {}) })
    this.draws.filter((d) => d.shapes).forEach((d, k) => d.issue(placement(d, k)))
    order(this.draws.filter((d) => !d.shapes)).forEach((d, k) => d.issue(placement(d, k)))
    this.backend.end()
  }

  dispose() { this.backend.dispose() }

  // Image `id`'s source rectangle, as the record's 14 floats from `at` say.
  private draw(id: number, f: Float32Array, at: number) {
    const image = this.images.get(id)
    if (!image || this.vector(image, f, at)) return
    this.load(image)
    const opaque = (!image.alpha || image === this.white) && f[at + 13] === 1
    if (image.grid) this.tiles(image.grid, f, at, (tile, part) => this.quad(tile, part, 0, 0, 0, opaque))
    else this.quad(image.page!, f, at, image.x, image.y, opaque)
  }

  // The ground, in its layer: a generated one's shapes into the ground's
  // layer, then each tile over it, cut by its mask. The shapes, each in front
  // of those before (backend.ts DEPTHS): the polygons, one draw (kept);
  // their patterns' tiles in view, each only where its polygon is in front;
  // the images merged onto them, over what is behind, under what is in front.
  private drawGround(images = false) {
    this.flush()
    this.paint()
    const layered = this.vectors()
    if (layered && this.shapes.length) {
      if (!images) {
        this.polygons ??= this.backend.polygons(...this.corners())
        const polygons = this.polygons
        this.marking = 'write'
        this.add(true, (p) => this.backend.drawPolygons(p, polygons)) // (opaque: writing depth)
      }
      for (const marking of images ? ['test'] as const : ['equal', 'test'] as const) {
        this.marking = marking
        this.shapes.forEach((shape, k) => {
          this.z = k * DEPTHS
          if ('image' in shape) {
            if (marking === 'equal') return
            const { width, height } = this.images.get(shape.image) ?? { width: 0, height: 0 }
            this.draw(shape.image, new Float32Array([0, 0, width, height, 1, 0, 0, 1, this.origin[0] + shape.x, this.origin[1] + shape.y, 1, 1, 1, 1]), 0)
          } else if (marking === 'equal') this.pattern(shape)
        })
        this.flush()
      }
      this.marking = null
      this.z = 0
    }
    // (`images`: under the 3D parts, only the images merged into the ground, as the engine has them: in the
    // shapes' layer, and the tiles that hold them)
    const boxes = this.shapes.flatMap((s) => {
      if (!images || !('image' in s)) return []
      const { width, height } = this.images.get(s.image) ?? { width: 0, height: 0 }
      return [[this.origin[0] + s.x, this.origin[1] + s.y, width, height]]
    })
    this.tiles(this.ground, new Float32Array([0, 0, this.ground.width, this.ground.height, 1, 0, 0, 1, 0, 0, 1, 1, 1, 1]), 0, (tile, part, t) => {
      const x0 = (t % this.ground.columns) * TILE, y0 = Math.floor(t / this.ground.columns) * TILE
      if (images && !boxes.some(([x, y, w, h]) => x < x0 + tile.width && x0 < x + w && y < y0 + tile.height && y0 < y + h)) return
      const quad = new Float32Array(QUAD_FLOATS), mask = this.mask.tiles[t]
      instance(quad, 0, part, 0, 0, 0, 0)
      this.add(false, (p) => this.backend.drawGround(p, tile, mask, quad, layered))
    })
  }

  // The shapes (or the ground's mesh) are drawn: remastered (with art), there
  // are some, and the reference is the ground as loaded (else the holes made
  // before it was sent are not known).
  private vectors() { return !!this.art && (this.shapes.length > 0 || this.painted) && this.memory.pristine }

  // A map's ground as its image's mesh (if it has one, once ready) into the
  // ground's layer, at the image's place, when shown over a device pixel an
  // image pixel (under, its pixels are as sharp); the first time, its cells
  // sent again as what is to be drawn over it (and, no longer drawn, as all).
  private paint() {
    if (!this.art || !this.memory.pristine || !this.groundImage || this.shapes.length) return
    const mesh = this.sharp ? this.meshOf(this.groundImage, true) : null
    if (!mesh?.frames.length) { if (this.painted && !this.sharp) this.again(false); return }
    this.marking = 'test'
    this.batch = { mesh, frame: 0 }
    this.next().set([1, 0, 0, 1, this.origin[0], this.origin[1], 0, 0, 1, 1, 1, 1], this.count++ * MESH_FLOATS)
    this.flush()
    this.marking = null
    if (!this.painted) this.again(true)
  }

  // Each cell sent shown again, for the mesh drawn under it or not.
  private again(painted: boolean) {
    this.painted = painted
    const columns = Math.ceil(this.ground.width / CELL)
    for (const key of this.sent) this.show(key, (key % columns) * CELL, Math.floor(key / columns) * CELL)
  }

  // The polygons' triangles' corners (x, y, z) and colours (premultiplied).
  private corners(): [Float32Array, Float32Array] {
    const polygons = this.shapes.map((shape, k) => [shape, k] as const).filter((e): e is [Extract<Shape, { polygon: Float32Array }>, number] => 'polygon' in e[0])
    const n = polygons.reduce((sum, [{ triangles }]) => sum + triangles.length / 2, 0)
    const corners = new Float32Array(n * 3), colors = new Float32Array(n * 4)
    let at = 0
    for (const [{ triangles, color: [r, g, b, a] }, k] of polygons)
      for (let c = 0; c < triangles.length; c += 2, at++) {
        corners.set([triangles[c], triangles[c + 1], k * DEPTHS], 3 * at)
        colors.set([r * a, g * a, b * a, a], 4 * at)
      }
    return [corners, colors]
  }

  // A polygon's pattern: its tiles over the part of its box in view (each an
  // image drawn as any other: its vector art, if it has some).
  private pattern({ box, pattern }: Extract<Shape, { polygon: Float32Array }>) {
    const [x, y] = this.origin, view = [-this.layer.m[4], -this.layer.m[5]] // the view's top left, in the ground
    const [left, top] = [Math.max(box[0], view[0] - x), Math.max(box[1], view[1] - y)]
    const [right, bottom] = [Math.min(box[2], view[0] + this.view[0] - x), Math.min(box[3], view[1] + this.view[1] - y)]
    const tile = pattern && this.images.get(pattern)
    if (!tile || left >= right || top >= bottom) return
    const { width: w, height: h } = tile
    for (let ty = Math.floor(top / h) * h; ty < bottom; ty += h)
      for (let tx = Math.floor(left / w) * w; tx < right; tx += w)
        this.draw(pattern, new Float32Array([0, 0, w, h, 1, 0, 0, 1, x + tx, y + ty, 1, 1, 1, 1]), 0)
  }

  // A quad of `texture`: the record's 14 floats from `at` (source x, y, width,
  // height, a, b, c, d, tx, ty, tint), the source moved by dx, dy in the texture.
  private quad(texture: Texture, f: Float32Array, at: number, dx: number, dy: number, opaque: boolean) {
    if (!this.batch || !('texture' in this.batch) || this.batch.texture !== texture) { this.flush(); this.batch = { texture }; this.batchOpaque = true }
    this.batchOpaque &&= opaque
    instance(this.next(), this.count++ * QUAD_FLOATS, f, at, dx, dy, this.z)
  }

  // Room for one more instance in `quads`.
  private next() {
    if ((this.count + 1) * QUAD_FLOATS > this.quads.length) {
      const grown = new Float32Array(this.quads.length * 2)
      grown.set(this.quads)
      this.quads = grown
    }
    return this.quads
  }

  // The quad's source drawn as its image's mesh frame, if there is one.
  private vector(image: Image, f: Float32Array, at: number): boolean {
    if (!image.origin || !this.art) return false
    const { path, x, y } = image.origin
    const mesh = this.meshOf(path)
    if (!mesh) return false
    const [sx, sy, sw, sh, a, b, c, d, tx, ty] = f.subarray(at, at + 10)
    const left = x + sx, top = y + sy
    const cell = (l: number, t: number, w: number, h: number) => `${Math.round(l)} ${Math.round(t)} ${Math.round(w)} ${Math.round(h)}`
    let cells = this.cells.get(mesh)
    if (!cells) this.cells.set(mesh, (cells = new Map(mesh.frames.map(({ box }, k) => [cell(box[0], box[1], box[2] - box[0], box[3] - box[1]), k]))))
    const frame = cells.get(cell(left, top, sw, sh))
    if (frame === undefined) return false
    const batch = this.batch
    if (!batch || !('mesh' in batch) || batch.mesh !== mesh || batch.frame !== frame) { this.flush(); this.batch = { mesh, frame } }
    const out = this.next(), q = this.count++ * MESH_FLOATS
    out.set([a, b, c, d, tx - a * left - c * top, ty - b * left - d * top, this.z, 0], q)
    out.set(f.subarray(at + 10, at + 14), q + 8)
    return true
  }

  // The mesh of the image at `path`, once its art is ready (`flat`: its motifs' uses drawn out: art.ts flatten).
  private meshOf(path: string, flat = false) {
    let mesh = this.meshes.get(path)
    if (!mesh) {
      const data = this.art?.mesh(path, flat)
      if (!data) return null
      this.meshes.set(path, (mesh = this.backend.mesh(data)))
    }
    return mesh
  }

  private string(pointer: number) {
    const end = this.heap.indexOf(0, pointer)
    return new TextDecoder().decode(this.heap.subarray(pointer, end))
  }

  // The batch so far, one draw.
  private flush() {
    const batch = this.batch, data = this.quads.slice(0, this.count * QUAD_FLOATS), count = this.count
    this.batch = null
    this.count = 0
    if (!count || !batch) return
    if ('mesh' in batch) this.add(false, (p) => this.backend.drawMesh(p, batch.mesh, batch.frame, data, count))
    else this.add(this.batchOpaque, (p) => this.backend.draw(p, batch.texture, data, count))
    this.stats.quads += count
  }

  // A draw in the current layer, issued once the frame is read (layers.ts: in what order).
  private add(opaque: boolean, issue: (p: Placement) => void) {
    this.draws.push({ layer: this.layer, step: this.step++, opaque, shapes: this.marking, issue })
    this.stats.draws++
  }

  // The source rectangle of a grid, one quad per tile it crosses and that is
  // in view (each placed where the whole rectangle's map puts that part).
  private tiles(grid: Grid, f: Float32Array, at: number, each = (tile: Texture, part: Float32Array, _t: number) => this.quad(tile, part, 0, 0, 0, false)) {
    const [sx, sy, sw, sh, a, b, c, d, tx, ty] = f.subarray(at, at + 10)
    const part = f.slice(at, at + 14)
    grid.tiles.forEach((tile, t) => {
      const x0 = (t % grid.columns) * TILE, y0 = Math.floor(t / grid.columns) * TILE
      const left = Math.max(sx, x0), top = Math.max(sy, y0)
      const right = Math.min(sx + sw, x0 + tile.width), bottom = Math.min(sy + sh, y0 + tile.height)
      if (left >= right || top >= bottom) return
      const ox = left - sx, oy = top - sy
      part.set([left - x0, top - y0, right - left, bottom - top, a, b, c, d, tx + a * ox + c * oy, ty + b * ox + d * oy])
      if (this.inView(part)) each(tile, part, t)
    })
  }

  // Whether a quad (as `instance` reads it) is in the frame, placed by its layer.
  private inView(q: Float32Array) {
    const [, , w, h] = q, [a, b, c, d, tx, ty] = compose(this.layer.m, q.subarray(4, 10))
    const xs = [tx, tx + a * w, tx + c * h, tx + a * w + c * h], ys = [ty, ty + b * w, ty + d * h, ty + b * w + d * h]
    return Math.max(...xs) > 0 && Math.min(...xs) < this.view[0] && Math.max(...ys) > 0 && Math.min(...ys) < this.view[1]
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
        this.lost = true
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
    this.polygons = null
    this.painted = false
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
    if (changed) this.show(key, x, y)
  }

  // A cell's pixels uploaded: its reference, or what was put on the shapes (or mesh).
  private show(key: number, x: number, y: number) {
    const tile = this.ground.tiles[Math.floor(y / TILE) * this.ground.columns + Math.floor(x / TILE)]
    const reference = this.memory.references.get(key), own = this.memory.put.get(key)
    const shown = new Uint32Array(CELL * CELL)
    if (reference) for (let p = 0; p < CELL * CELL; p++) if (!this.vectors() || own?.[p]) shown[p] = reference[p]
    this.backend.upload(tile, x % TILE, y % TILE, CELL, CELL,
      this.pixels({ pixels: 0, pitch: CELL * 4, alpha: true }, 0, 0, CELL, CELL, new Uint8Array(shown.buffer)))
  }
}

// A polygon's triangles (x, y per corner), moved by `origin`: its inside.
function triangulate(polygon: Float32Array, [x, y]: number[]) {
  const corners = earcut(polygon), out = new Float32Array(corners.length * 2)
  corners.forEach((k, j) => out.set([polygon[2 * k] + x, polygon[2 * k + 1] + y], 2 * j))
  return out
}

// A quad's 16 floats at `out[q]` from a record's 14 at `f[at]`, its source moved by dx, dy.
function instance(out: Float32Array, q: number, f: Float32Array, at: number, dx: number, dy: number, z: number) {
  out[q] = f[at] + dx; out[q + 1] = f[at + 1] + dy
  for (let k = 2; k < 10; k++) out[q + k] = f[at + k]
  out[q + 10] = 1 // texels per image pixel
  out[q + 11] = z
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
