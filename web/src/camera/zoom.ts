// The view's zoom, page side: gestures move a target within the range the
// engine reports (hud/frame.ts), and the zoom shown eases toward it. The
// engine's camera does the rest (map/camera.cpp SetZoom): the world point
// under the anchor stays put, the view stays within the map.

export interface Zoom {
  /** What the engine is told, easing toward `target`. */
  shown: number
  target: number
  /** The range: the whole map in view .. the closest. */
  min: number
  max: number
}

/** Time constant of the easing (ms): the gap to the target shrinks by e every SMOOTHING_MS. */
export const SMOOTHING_MS = 60
/** The zoom a mouse wheel's notch (100 px of deltaY) multiplies the target by. */
export const WHEEL_NOTCH = 1.25
/** A trackpad's pinch (ctrl + wheel) scales by e^(-deltaY / PINCH_PX), as browsers zoom pages. */
export const PINCH_PX = 100
/** The zoom a key press (+ or -) multiplies the target by. */
export const KEY_STEP = 1.25

const LINE_PX = 40, PAGE_PX = 800 // WheelEvent.deltaMode 1 (lines), 2 (pages) in pixels

export const newZoom = (): Zoom => ({ shown: 1, target: 1, min: 1, max: 1 })

const clamp = (z: Zoom, v: number) => Math.min(z.max, Math.max(z.min, v))

/** Multiplies the target by `factor`, stopping at the range's ends (a gesture
 *  reversed there acts at once: nothing to unwind). */
export function zoomBy(z: Zoom, factor: number) {
  z.target = clamp(z, z.target * factor)
}

/** A wheel event's zoom factor: a trackpad pinch (ctrl) follows the fingers, a wheel steps. */
export function wheelFactor(e: { deltaY: number; deltaMode: number; ctrlKey: boolean }) {
  const px = e.deltaY * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1)
  return e.ctrlKey ? Math.exp(-px / PINCH_PX) : WHEEL_NOTCH ** (-px / 100)
}

/** Holding a trigger (0..1) zooms out from `base` toward the whole map. */
export function peek(z: Zoom, base: number, pressure: number) {
  z.target = clamp(z, base * (z.min / base) ** pressure)
}

/** The engine's range (and, while idle, its zoom: a new game, a clamp). */
export function setRange(z: Zoom, min: number, max: number, engine: number) {
  z.min = min
  z.max = max
  if (z.shown === z.target) z.shown = z.target = engine
  z.target = clamp(z, z.target)
}

/** Eases the shown zoom toward the target for `dt` ms: exponentially in
 *  log scale, so frame rate independent and never past the target. True while it moves. */
export function ease(z: Zoom, dt: number) {
  if (z.shown === z.target) return false
  z.shown *= (z.target / z.shown) ** (1 - Math.exp(-dt / SMOOTHING_MS))
  if (Math.abs(Math.log(z.target / z.shown)) < 1e-3) z.shown = z.target
  return true
}

/** A page point (CSS px) in frame pixels, given where the frame is on the page (frame.ts view). */
export function toFrame(x: number, y: number, view: { scale: number; left: number; top: number }): [number, number] {
  return [(x - view.left) / view.scale, (y - view.top) / view.scale]
}

/** Two fingers: their midpoint (the anchor) and their distance. */
export function pinch(a: { clientX: number; clientY: number }, b: { clientX: number; clientY: number }) {
  return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }
}
