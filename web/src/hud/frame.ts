// The engine's per-frame data (engine/src/web/overlay.cpp ReportFrame): what
// moves with the world — labels over the characters, the minimap's markers,
// the strength bar. It arrives once a drawn frame as a Float32Array and is
// applied straight to the DOM by whoever listens (no reactivity), plus the
// minimap's terrain image when the ground redraws it.

/** Header fields of the frame array; see overlay.cpp for the layout. */
export const F = { width: 0, height: 1, strength: 2, lastStrength: 3, water: 4, camX: 5, camY: 6, camW: 7, camH: 8, characters: 9, boxes: 10, zoom: 11, zoomMin: 12, zoomMax: 13,
  /** The camera's top left and the world's size, in world pixels. */
  worldX: 14, worldY: 15, worldW: 16, worldH: 17,
  /** The zoom that shows the original's view: 1, less in a coarse frame (Toaster Oven). */
  base: 18 } as const
const HEADER = 19, CHARACTER = 7, BOX = 4

export interface CharacterFrame { x: number; y: number; energy: number; lost: number; flags: number; mx: number; my: number }
export interface BoxFrame { mx: number; my: number; kind: number; frame: number }
/** CharacterFrame.flags */
export const LABEL = { name: 1, bar: 2, lost: 4, dead: 8, active: 16, minimap: 32 } as const

export function character(d: Float32Array, i: number): CharacterFrame {
  const o = HEADER + i * CHARACTER
  return { x: d[o], y: d[o + 1], energy: d[o + 2], lost: d[o + 3], flags: d[o + 4], mx: d[o + 5], my: d[o + 6] }
}
export function box(d: Float32Array, i: number): BoxFrame {
  const o = HEADER + d[F.characters] * CHARACTER + i * BOX
  return { mx: d[o], my: d[o + 1], kind: d[o + 2], frame: d[o + 3] }
}

/** The last frame's place on the page (frameToPage): CSS px per frame pixel, origin;
 *  `unit`: CSS px per pixel of the original's frame, which sizes what the page draws over it. */
export const view = { scale: 1, left: 0, top: 0, unit: 1 }
/** The last frame's data (a copy), null before the first. */
export let lastFrame: Float32Array | null = null

/** A page point (CSS px) in world pixels, by frame `d`'s camera; and back. */
export const toWorld = (d: Float32Array, x: number, y: number): [number, number] =>
  [d[F.worldX] + (x - view.left) / view.scale / d[F.zoom], d[F.worldY] + (y - view.top) / view.scale / d[F.zoom]]
export const toPage = (d: Float32Array, x: number, y: number): [number, number] =>
  [view.left + (x - d[F.worldX]) * d[F.zoom] * view.scale, view.top + (y - d[F.worldY]) * d[F.zoom] * view.scale]

type FrameListener = (d: Float32Array) => void
type MinimapImage = { width: number; height: number; rgba: Uint8Array<ArrayBuffer> }
const frameListeners = new Set<FrameListener>()
const minimapListeners = new Set<(img: MinimapImage) => void>()
let lastMinimap: MinimapImage | null = null

/** Engine hooks (web/overlay.cpp), installed on the module by bridge.ts. */
export const sink = {
  frame(d: Float32Array) {
    const canvas = document.getElementById('canvas') as HTMLCanvasElement | null
    if (canvas) Object.assign(view, frameToPage(canvas, d[F.width], d[F.height]))
    view.unit = view.scale * d[F.base]
    lastFrame = d.slice()
    for (const l of frameListeners) l(d)
  },
  minimap(width: number, height: number, rgba: Uint8Array<ArrayBuffer>) {
    lastMinimap = { width, height, rgba }
    for (const l of minimapListeners) l(lastMinimap)
  },
  reset() { lastMinimap = lastFrame = null },
}

/** Calls `fn` with each frame's data until the returned function is called. */
export function onFrame(fn: FrameListener) { frameListeners.add(fn); return () => void frameListeners.delete(fn) }
/** Calls `fn` with the minimap's terrain now (if known) and when it changes. */
export function onMinimap(fn: (img: MinimapImage) => void) {
  minimapListeners.add(fn)
  if (lastMinimap) fn(lastMinimap)
  return () => void minimapListeners.delete(fn)
}

/** Where frame pixels land on the page (the canvas covers it, App.vue): the
 *  canvas shows the frame scaled by a whole `zoom` (SDL's integer scaling,
 *  centred), its backing store shown at `css` CSS px per device pixel.
 *  Returns CSS px per frame pixel and the frame's origin in CSS px. */
export function frameToPage(canvas: { width: number; height: number; clientWidth: number }, frameW: number, frameH: number) {
  const zoom = Math.max(1, Math.floor(Math.min(canvas.width / frameW, canvas.height / frameH)))
  const css = canvas.clientWidth / canvas.width || 1
  return {
    scale: zoom * css,
    left: Math.floor((canvas.width - frameW * zoom) / 2) * css,
    top: Math.floor((canvas.height - frameH * zoom) / 2) * css,
  }
}
