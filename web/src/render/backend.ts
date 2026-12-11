// What the world renderer (scene.ts) needs from the GPU: textures it fills a
// rectangle at a time, batches of instanced quads, the vector art's meshes
// (art.ts), drawn in order, clipped to a polygon or not, and the ground. One backend per graphics API (webgl.ts); each
// keeps its shaders beside it.
import type { MeshData } from './art'

/** A texture of the backend, RGBA8 holding premultiplied B, G, R, A (SDL's byte order). */
export type Texture = { readonly width: number; readonly height: number }


/**
 * Per quad, 16 floats (QUAD_FLOATS):
 *   source x, y (texels), width, height (image pixels);
 *   a, b, c, d, then tx, ty: frame pixel = (a x + c y + tx, b x + d y + ty) for
 *   image pixel (x, y) of the source; texels per image pixel; unused;
 *   tint r, g, b, alpha (straight, 0-1).
 * The source is sampled sharply (texels stay square when magnified, smoothed
 * over one screen pixel) and never outside its rectangle.
 */
export const QUAD_FLOATS = 16

/** A mesh on the GPU, and its frames' triangles. */
export type Mesh = { readonly frames: MeshData['frames'] }

export interface Backend {
  /** What it draws on. */
  readonly canvas: HTMLCanvasElement
  readonly maxTextureSize: number
  /** A transparent texture. */
  texture(width: number, height: number): Texture
  /** Writes `pixels` (width × height × 4 bytes) at x, y. */
  upload(texture: Texture, x: number, y: number, width: number, height: number, pixels: Uint8Array): void
  release(texture: Texture): void
  /**
   * A new frame of `frame` pixels, scaled by `zoom` and centred on the canvas
   * (black around); what is drawn is in view pixels, `scale` frame pixels each.
   */
  begin(frame: [number, number], zoom: number, scale: number): boolean
  draw(texture: Texture, quads: Float32Array, count: number): void
  mesh(data: MeshData): Mesh
  /**
   * Frame `frame` of `mesh`, its image pixels mapped to view pixels by `m`
   * (a b c d tx ty, as a quad's), its colour times `tint` (r, g, b, alpha, straight).
   */
  drawMesh(mesh: Mesh, frame: number, m: ArrayLike<number>, tint: ArrayLike<number>): void
  /**
   * What is drawn next is clipped to the inside (even-odd) of a polygon (x, y
   * pairs, mapped to view pixels by `m`), until `clip(null)`.
   */
  clip(polygon: Float32Array | null, m: ArrayLike<number>): void
  /** What is drawn next goes into the ground's layer (cleared, the frame's size), until `layer(false)`. */
  layer(on: boolean): void
  /**
   * A quad (as `draw`'s) of a ground tile: its pixels over the layer, if
   * `layered`, then darkened and dug as its `mask` says (bytes: dug, 0 or
   * 255; darkened, its colour halved 0 to 7 times, 32 each; empty, 0 or 255), along the mask's 0.5 contours, smooth at any
   * zoom (the mask filtered, its edge one screen pixel wide), and cut where
   * the ground is empty all around.
   */
  drawGround(texture: Texture, mask: Texture, quad: Float32Array, layered: boolean): void
  end(): void
  dispose(): void
}
