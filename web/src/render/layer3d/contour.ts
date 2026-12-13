// A mask's exact border as closed polylines, and isolines of a field.
//
// The mask is a layer's play-plane mask: pixel (x, y) is solid or not, and a
// point is "in" it when the pixel whose centre it is, is solid. A border
// traced by marching squares between pixel centres keeps every centre on its
// side, so rasterizing the border at pixel centres (even-odd) gives the mask
// back, bit for bit; simplified, it is only where no pixel centre changes side.

/** A binary image: `data[y * width + x]` is 1 where solid. */
/** `closed`: the image's edges past which nothing is (bits: 1 left, 2 right, 4 top, 8 bottom; a map's pad there), where a
 *  solid from it ends round as at any border; past the others the ground goes on (cut there). */
export type Mask = { width: number; height: number; data: Uint8Array; closed?: number }
/** A closed polyline, x0 y0 x1 y1 …, the last point joined to the first. */
export type Ring = number[]

/** A field's value at pixel centre (x, y), defined beyond the image too. */
type Field = (x: number, y: number) => number

export const at = (m: Mask, x: number, y: number) => (x >= 0 && y >= 0 && x < m.width && y < m.height ? m.data[y * m.width + x] : 0)

/** Which pixel centres are inside, over the image grown by one pixel all round (row by row, (w + 2) × (h + 2)). */
export function insideGrid(width: number, height: number, inside: (x: number, y: number) => boolean): Uint8Array {
  const W = width + 2, grid = new Uint8Array(W * (height + 2))
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (inside(x, y)) grid[(y + 1) * W + x + 1] = 1
  return grid
}

/**
 * The isolines between pixel centres inside and outside (`grid`, from
 * insideGrid), as closed rings with the inside on their right (y down).
 * `cross(x0, y0, x1, y1)` places the crossing between an inside centre and an
 * outside one (0: at the first, 1: at the second); `join(x, y)`: whether the
 * cell right and down of centre (x, y), a saddle, has its insides joined.
 */
export function isolines(width: number, height: number, grid: Uint8Array,
  cross: (x0: number, y0: number, x1: number, y1: number) => number, join: (x: number, y: number) => boolean): Ring[] {
  const W = width + 2
  const inside = (x: number, y: number) => grid[(y + 1) * W + x + 1] === 1
  const edge = (x: number, y: number, vertical: number) => (((y + 1) * W + (x + 1)) << 1) | vertical
  const next = new Map<number, number>() // a crossing to the next one along its ring
  const point = new Map<number, [number, number]>()
  const place = (e: number, x0: number, y0: number, x1: number, y1: number) => {
    if (point.has(e)) return
    const [a, b, s] = inside(x0, y0) ? [x0, y0, 1] : [x1, y1, -1] // from the inside centre
    const t = cross(a, b, s > 0 ? x1 : x0, s > 0 ? y1 : y0)
    point.set(e, [a + 0.5 + (x1 - x0) * s * t, b + 0.5 + (y1 - y0) * s * t])
  }
  for (let y = -1; y < height; y++) {
    const row = (y + 1) * W
    for (let x = -1; x < width; x++) {
      const c = row + x + 1, sum = grid[c] + grid[c + 1] + grid[c + W] + grid[c + W + 1]
      if (sum === 0 || sum === 4) continue
      const tl = grid[c] === 1, tr = grid[c + 1] === 1, br = grid[c + W + 1] === 1, bl = grid[c + W] === 1
      // The cell's sides clockwise (y down), each from one corner to the next.
      const sides: [number, boolean, boolean, number, number, number, number][] = [
        [edge(x, y, 0), tl, tr, x, y, x + 1, y], [edge(x + 1, y, 1), tr, br, x + 1, y, x + 1, y + 1],
        [edge(x, y + 1, 0), br, bl, x, y + 1, x + 1, y + 1], [edge(x, y, 1), bl, tl, x, y, x, y + 1]]
      for (const [e, a, b, ...ends] of sides) if (a !== b) place(e, ...(ends as [number, number, number, number]))
      // Each crossing leaving the inside (clockwise) goes on to one entering it: the next side's
      // round the corner it cuts off, or in a saddle whose inside is joined, the side after.
      const leaves = [0, 1, 2, 3].filter((k) => sides[k][1] && !sides[k][2])
      const enters = (k: number) => !sides[k][1] && sides[k][2]
      const saddle = leaves.length === 2, joined = saddle && join(x, y)
      for (const k of leaves) {
        let j = (k + (saddle && !joined ? 3 : 1)) % 4
        while (!enters(j)) j = (j + 1) % 4
        next.set(sides[k][0], sides[j][0])
      }
    }
  }
  const rings: Ring[] = []
  for (const start of next.keys()) {
    if (!point.has(start)) continue
    const ring: Ring = []
    for (let e = start; point.has(e); e = next.get(e)!) {
      ring.push(...point.get(e)!)
      point.delete(e)
    }
    rings.push(ring)
  }
  return rings
}

/** The mask smoothed (a 5 × 5 binomial blur) at one pixel centre: where its border crosses, smoothly. */
function smoothed(mask: Mask): Field {
  const k = [1, 4, 6, 4, 1]
  return (x, y) => {
    let s = 0
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) s += k[i + 2] * k[j + 2] * at(mask, x + i, y + j)
    return s / 256
  }
}

/**
 * The mask's border: rings with the solid side on their right (holes run the
 * other way). Each point stays on the side between its two pixel centres
 * (one solid, one not; never nearer than EDGE to either), so the rings give
 * the mask back exactly wherever along those sides they cross; there they are
 * smoothed into curves (from where the blurred mask crosses one half, then
 * each point drawn toward its neighbours, along its side only). Where the
 * solid meets the image's edge, the ring runs along that edge exactly
 * (onImageEdge), as straight as the image's side.
 */
export function border(mask: Mask, passes = 32): Ring[] {
  const f = smoothed(mask)
  const { width: w, height: h } = mask
  const inImage = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h
  const cross = (x0: number, y0: number, x1: number, y1: number) => {
    if (!inImage(x1, y1)) return 0.5 // on the image's edge
    const a = f(x0, y0), b = f(x1, y1)
    return a > 0.5 && b < 0.5 ? Math.min(1 - EDGE, Math.max(EDGE, (a - 0.5) / (a - b))) : 0.5
  }
  const rings = isolines(w, h, insideGrid(w, h, (x, y) => at(mask, x, y) === 1), cross, (x, y) =>
    f(x, y) + f(x + 1, y) + f(x, y + 1) + f(x + 1, y + 1) >= 2)
  for (const r of rings) {
    smoothAlongSides(r, w, h, passes)
    for (let k = 0; k < r.length; k++) r[k] = Math.fround(r[k]) // as a model stores them: exact there too
  }
  return rings
}

/** How near a pixel centre a border may pass, pixels. */
const EDGE = 0.05

/** Whether a border point lies on the image's edge (where the solid is cut by it, not rounded). */
export const onImageEdge = (x: number, y: number, width: number, height: number) => x === 0 || y === 0 || x === width || y === height

/**
 * Each point of a border ring toward the middle of its neighbours, `passes`
 * times, moving only along the side between pixel centres it is on (a point
 * on a horizontal side has y = row + ½ and moves in x; on a vertical one, in
 * y), never nearer than EDGE to a centre: the ring stays exact, its curve smooth.
 */
function smoothAlongSides(r: Ring, w: number, h: number, passes: number) {
  const n = r.length >> 1
  const axis = new Int8Array(n), lo = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    const x = r[2 * k], y = r[2 * k + 1]
    if (onImageEdge(x, y, w, h)) { axis[k] = -1; continue }
    axis[k] = Number.isInteger(y - 0.5) ? 0 : 1 // 0: moves in x
    lo[k] = Math.floor(r[2 * k + axis[k]] - 0.5) + 0.5 + EDGE
  }
  for (let pass = 0; pass < passes; pass++) for (let k = 0; k < n; k++) {
    if (axis[k] < 0) continue
    const a = (k + n - 1) % n, b = (k + 1) % n, c = axis[k]
    const target = (r[2 * a + c] + r[2 * b + c]) / 2
    r[2 * k + c] = Math.min(lo[k] + 1 - 2 * EDGE, Math.max(lo[k], target))
  }
}

/**
 * Rings with fewer points: each run of points replaced by its chord where it
 * strays less than `tolerance` pixels from it and no pixel centre lies
 * between the run and the chord (so the mask the rings give is unchanged).
 */
export function simplify(rings: Ring[], tolerance: number, pinned: (ring: Ring, k: number) => boolean = () => false): Ring[] {
  return rings.map((ring) => {
    const n = ring.length >> 1
    if (n < 4) return ring
    const keep = new Uint8Array(n)
    keep[0] = keep[farthest(ring, 0)] = 1
    for (let k = 0; k < n; k++) if (pinned(ring, k)) keep[k] = 1
    const stack: [number, number][] = []
    for (let k = 0, first = -1, last = -1; k <= n; k++) if (k === n || keep[k]) {
      if (last >= 0) stack.push([last, k === n ? first + n : k])
      if (first < 0) first = k
      last = k
    }
    while (stack.length) {
      const [i, j] = stack.pop()!
      if (j - i < 2) continue
      let worst = 0, split = (i + j) >> 1
      const [ax, ay, bx, by] = [ring[2 * i], ring[2 * i + 1], ring[2 * (j % n)], ring[2 * (j % n) + 1]]
      for (let k = i + 1; k < j; k++) {
        const d = distance(ring[2 * k], ring[2 * k + 1], ax, ay, bx, by)
        if (d > worst) { worst = d; split = k }
      }
      if (worst <= tolerance && !centreBetween(ring, i, j)) continue
      keep[split] = 1
      stack.push([i, split], [split, j])
    }
    const out: Ring = []
    for (let k = 0; k < n; k++) if (keep[k]) out.push(ring[2 * k], ring[2 * k + 1])
    return out
  })
}

function farthest(ring: Ring, from: number): number {
  let best = from, d = -1
  for (let k = 0; k < ring.length >> 1; k++) {
    const dx = ring[2 * k] - ring[2 * from], dy = ring[2 * k + 1] - ring[2 * from + 1], e = dx * dx + dy * dy
    if (e > d) { d = e; best = k }
  }
  return best
}

function distance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0
  const ex = px - ax - t * dx, ey = py - ay - t * dy
  return Math.sqrt(ex * ex + ey * ey)
}

/** Whether a pixel centre lies inside the polygon of points i…j of `ring` closed by its chord (even-odd, by rows). */
function centreBetween(ring: Ring, i: number, j: number): boolean {
  const n = ring.length >> 1, rows = new Map<number, number[]>()
  for (let k = i; k <= j; k++) {
    const a = k % n, b = k === j ? i : (k + 1) % n // the chord closes it
    const x0 = ring[2 * a], y0 = ring[2 * a + 1], x1 = ring[2 * b], y1 = ring[2 * b + 1]
    // Rows of centres (y + 0.5) the edge crosses, half-open
    for (let y = Math.ceil(Math.min(y0, y1) - 0.5); y + 0.5 < Math.max(y0, y1); y++) {
      const c = y + 0.5
      if (c < Math.min(y0, y1)) continue
      const xs = rows.get(y) ?? rows.set(y, []).get(y)!
      xs.push(x0 + ((c - y0) / (y1 - y0)) * (x1 - x0))
    }
  }
  for (const xs of rows.values()) {
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2) if (Math.ceil(xs[k] - 0.5) + 0.5 <= xs[k + 1]) return true
  }
  return false
}

/** The pixels whose centres the rings enclose (even-odd): a mask. */
export function rasterize(segments: ArrayLike<number>, width: number, height: number): Mask {
  // segments: x0 y0 x1 y1 per segment (a ring's edges, or a mesh's slice)
  const rows: number[][] = Array.from({ length: height }, () => [])
  for (let s = 0; s + 3 < segments.length; s += 4) {
    const [x0, y0, x1, y1] = [segments[s], segments[s + 1], segments[s + 2], segments[s + 3]]
    for (let y = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5)); y < height && y + 0.5 < Math.max(y0, y1); y++) {
      const c = y + 0.5
      if (c >= Math.min(y0, y1)) rows[y].push(x0 + ((c - y0) / (y1 - y0)) * (x1 - x0))
    }
  }
  const data = new Uint8Array(width * height)
  rows.forEach((xs, y) => {
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x < width && x + 0.5 < xs[k + 1]; x++) data[y * width + x] = 1
  })
  return { width, height, data }
}

/** A ring's edges as segments (x0 y0 x1 y1 each). */
export function segments(rings: Ring[]): number[] {
  const out: number[] = []
  for (const r of rings) for (let k = 0, n = r.length >> 1; k < n; k++) {
    const j = (k + 1) % n
    out.push(r[2 * k], r[2 * k + 1], r[2 * j], r[2 * j + 1])
  }
  return out
}
