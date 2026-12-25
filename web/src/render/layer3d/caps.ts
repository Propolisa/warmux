// What a world renderer can draw beyond the 2D layers, for the menus: a map
// with 3D parts (contract.ts) is offered only where they are drawn. No
// imports: the menus read this without loading a renderer.

export type RendererCaps = { supports3dLayers: boolean }

/** What a world renderer with the 3D layers hooked in (createLayer3d) declares in what it attaches with. */
export const RENDERER_CAPS: RendererCaps = { supports3dLayers: true }
/** The software renderer's, or none's. */
export const NO_CAPS: RendererCaps = { supports3dLayers: false }

/** A renderer's caps from what it attached with (absent: none). */
export const capsOf = (attached: unknown): RendererCaps =>
  ({ supports3dLayers: (attached as Partial<RendererCaps> | null | undefined)?.supports3dLayers === true })

/**
 * The caps to expect before a renderer is attached, from the settings (the
 * engine's bridge: the GPU draws the world when Remastered, above Low (and what is under it), with
 * WebGL 2; else the software renderer).
 */
export const expectedCaps = (graphics: string, remastered: boolean, webgl2: boolean): RendererCaps =>
  ({ supports3dLayers: remastered && graphics !== 'low' && graphics !== 'toaster' && graphics !== 'abacus' && webgl2 })
