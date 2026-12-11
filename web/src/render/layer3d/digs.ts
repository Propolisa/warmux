// The circles dug in the ground (GROUND_DIG: explosions, map/tileitem.cpp)
// as distance fields over the ground, for the 3D parts' material to cut
// through z (a cylinder per circle) and darken their rims, as the 2D ground
// is cut and darkened by the same circles: no remeshing.

/** Ground pixels per texel. */
export const SCALE = 2
/** Distances kept, pixels: [−NEAR, 256 / STEPS − NEAR). */
export const NEAR = 8, STEPS = 8

/** Two bytes per texel: the distance outside the nearest hole (< 0: dug), and outside the nearest darkened rim. */
export class DigField {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array
  constructor(groundWidth: number, groundHeight: number) {
    this.width = Math.ceil(groundWidth / SCALE) + 1
    this.height = Math.ceil(groundHeight / SCALE) + 1
    this.data = new Uint8Array(this.width * this.height * 2).fill(255)
  }

  /** A circle dug at (x, y) (pixel centres, as the renderer keeps them), its rim `border` pixels wide. */
  dig(x: number, y: number, radius: number, border: number) {
    const reach = radius + border + 256 / STEPS
    const x0 = Math.max(0, Math.floor((x - reach) / SCALE)), x1 = Math.min(this.width - 1, Math.ceil((x + reach) / SCALE))
    const y0 = Math.max(0, Math.floor((y - reach) / SCALE)), y1 = Math.min(this.height - 1, Math.ceil((y + reach) / SCALE))
    const encode = (d: number) => Math.max(0, Math.min(255, Math.round((d + NEAR) * STEPS)))
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      const dx = tx * SCALE - x, dy = ty * SCALE - y, d = Math.sqrt(dx * dx + dy * dy) - radius, i = 2 * (ty * this.width + tx)
      this.data[i] = Math.min(this.data[i], encode(d))
      this.data[i + 1] = Math.min(this.data[i + 1], encode(d - border))
    }
  }

  /** The distances at ground pixel (x, y), as the material reads them (bilinear between texels). */
  at(x: number, y: number): [number, number] {
    const fx = x / SCALE, fy = y / SCALE, ix = Math.min(this.width - 2, Math.floor(fx)), iy = Math.min(this.height - 2, Math.floor(fy))
    const tx = fx - ix, ty = fy - iy
    return [0, 1].map((c) => {
      const v = (i: number, j: number) => this.data[2 * ((iy + j) * this.width + ix + i) + c]
      const s = (v(0, 0) * (1 - tx) + v(1, 0) * tx) * (1 - ty) + (v(0, 1) * (1 - tx) + v(1, 1) * tx) * ty
      return s / STEPS - NEAR
    }) as [number, number]
  }
}
