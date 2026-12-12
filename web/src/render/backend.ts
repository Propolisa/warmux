// What the world renderer (scene.ts) needs from the GPU: textures it fills a
// rectangle at a time, and draws placed in the scene's layers (layers.ts):
// batches of instanced quads, the vector art's meshes (art.ts), the ground's
// tiles, and the generated ground's shapes (into the ground's layer, which
// its tiles are drawn over). babylon.ts: as a Babylon scene, on WebGPU or WebGL2.
import type { MeshData } from './art'
import type { Look } from './layers'

/** A texture of the backend, RGBA8 holding premultiplied B, G, R, A (SDL's byte order). */
export type Texture = { readonly width: number; readonly height: number }

/**
 * Per quad, 16 floats (QUAD_FLOATS):
 *   source x, y (texels), width, height (image pixels);
 *   a, b, c, d, then tx, ty: layer pixel = (a x + c y + tx, b x + d y + ty) for
 *   image pixel (x, y) of the source; texels per image pixel; z (DEPTHS);
 *   tint r, g, b, alpha (straight, 0-1).
 * The source is sampled sharply (texels stay square when magnified, smoothed
 * over one screen pixel) and never outside its rectangle.
 */
export const QUAD_FLOATS = 16

/**
 * Where a draw goes: at `depth` (0 front to 1 back), its layer's pixels mapped
 * to view pixels by `m` (a b c d tx ty), shaded by the layer's `look`, `order`
 * among the frame's draws (the transparent ones are drawn in it). `opaque`: it
 * hides what is behind (writes depth); `front`: in front of the ground (over
 * its 3D parts too); `screen`: over the scene, as the interface; `shapes`:
 * into the ground's layer, by its z there (DEPTHS): 'write' (the polygons,
 * hiding what is behind), 'equal' (only where its polygon is the one in
 * front: its pattern), 'test' (over what is behind, under what is in front).
 */
export type Placement = {
  depth: number; m: number[]; look: Look; order: number; opaque: boolean; front: boolean; screen: boolean
  shapes?: 'write' | 'equal' | 'test'
}

/**
 * Per mesh instance, 16 floats (MESH_FLOATS): a, b, c, d, tx, ty (image
 * pixels to the layer's), z (DEPTHS), unused, tint r, g, b, alpha (straight,
 * 0-1), 4 unused.
 */
export const MESH_FLOATS = 16

/**
 * The z of what is drawn into the ground's layer (an instance's, a polygon
 * corner's), in world units: each polygon in front of those before, DEPTHS
 * further (the first at 0).
 */
export const DEPTHS = -1 / 16

/** Polygons on the GPU. */
export type Polygons = { readonly corners: number }

/** A mesh on the GPU, and its frames' triangles. */
export type Mesh = { readonly frames: MeshData['frames'] }

export interface Backend {
  readonly maxTextureSize: number
  /** A transparent texture. */
  texture(width: number, height: number): Texture
  /** Writes `pixels` (width × height × 4 bytes) at x, y. */
  upload(texture: Texture, x: number, y: number, width: number, height: number, pixels: Uint8Array): void
  release(texture: Texture): void
  /**
   * A new frame of `frame` pixels, scaled by `zoom` and centred on the canvas
   * (black around); what is drawn is in view pixels, `scale` frame pixels each.
   * False: not now (nothing is drawn).
   */
  begin(frame: [number, number], zoom: number, scale: number): boolean
  draw(p: Placement, texture: Texture, quads: Float32Array, count: number): void
  mesh(data: MeshData): Mesh
  /** Frame `frame` of `mesh`, `count` times, as `instances` (MESH_FLOATS each) place and tint it. */
  drawMesh(p: Placement, mesh: Mesh, frame: number, instances: Float32Array, count: number): void
  /** Polygons, kept: their triangles' corners (x, y, z: layer pixels, DEPTHS) and colours (r, g, b, alpha: premultiplied, 0-1). */
  polygons(corners: Float32Array, colors: Float32Array): Polygons
  drawPolygons(p: Placement, polygons: Polygons): void
  /**
   * A quad (as `draw`'s) of a ground tile: its pixels over the ground's layer,
   * if `layered`, then darkened and dug as its `mask` says (bytes: dug, 0 or
   * 255; darkened, its colour halved 0 to 7 times, 32 each; empty, 0 or 255),
   * along the mask's 0.5 contours, smooth at any zoom (the mask filtered, its
   * edge one screen pixel wide), and cut where the ground is empty all around.
   */
  drawGround(p: Placement, texture: Texture, mask: Texture, quad: Float32Array, layered: boolean): void
  /**
   * The map's 3D parts (layer3d/, docs/ARCHITECTURE.md "3D layers"), with a
   * renderer that has them: a ground (GROUND_SIZE: `serial` which one, its
   * image's pixel (0, 0) at x, y), a circle dug in it, an image merged into it
   * (its pixels: GROUND_IMAGE, as its polygons), and the ground's layer
   * drawn by them this frame (between begin and end; false: they are not
   * ready, or the map has none: the 2D ground is drawn); the water's top as
   * drawn this frame (its layer's pixels, as the ground's), when in view.
   */
  layer3d?: {
    ground(serial: number, width: number, height: number, x: number, y: number): void
    dig(x: number, y: number, radius: number, border: number): void
    merged(x: number, y: number, width: number, height: number): void
    draw(m: number[], depth: number): boolean
    water(y: number): void
  }
  /** Draws the frame. */
  end(): void
  dispose(): void
}
