// What the world renderer (scene.ts) needs from the GPU: textures it fills a
// rectangle at a time, and batches of instanced quads drawn in order. One
// backend per graphics API (webgl.ts); each keeps its shader beside it.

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

export interface Backend {
  readonly maxTextureSize: number
  /** A transparent texture. */
  texture(width: number, height: number): Texture
  /** Writes `pixels` (width × height × 4 bytes) at x, y. */
  upload(texture: Texture, x: number, y: number, width: number, height: number, pixels: Uint8Array): void
  release(texture: Texture): void
  /** A new frame of `frame` pixels, scaled by `zoom` and centred on the canvas (black around). */
  begin(frame: [number, number], zoom: number): boolean
  draw(texture: Texture, quads: Float32Array, count: number): void
  end(): void
  dispose(): void
}
