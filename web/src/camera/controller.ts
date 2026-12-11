// Zoom gestures over the game's canvas (docs/ARCHITECTURE.md "Zoom"), each
// anchored where it happens: a two-finger pinch, the mouse wheel and a
// trackpad's pinch (ctrl + wheel, never the browser's page zoom here), the
// + and - keys, and a controller's LT (gamepad.ts). Shift + wheel keeps the
// original's wheel: the weapon's timer or angle. The engine never sees the
// wheel, nor a pinch past its first finger's press, which the pinch cancels
// (no pan, no click, no long press).
import { command, game } from '../engine/session'
import { F, onFrame, view } from '../hud/frame'
import { ease, KEY_STEP, newZoom, peek as peekFrom, pinch, setRange, toFrame, wheelFactor, zoomBy } from './zoom'

const zoom = newZoom()
let anchor: [number, number] = [0, 0] // frame pixels
let centre: [number, number] = [0, 0]
let last = 0, easing = false

function animate(now: number) {
  easing = ease(zoom, Math.max(0, now - last))
  last = now
  if (!easing) return
  command({ type: 'zoom', zoom: zoom.shown, x: anchor[0], y: anchor[1] })
  requestAnimationFrame(animate)
}
function moved(at: [number, number]) {
  anchor = at
  if (easing || zoom.shown === zoom.target) return
  easing = true
  last = performance.now()
  requestAnimationFrame(animate)
}
const zoomAt = (factor: number, at: [number, number]) => { zoomBy(zoom, factor); moved(at) }

/** A controller's trigger (0..1) held: the view zooms out toward the whole map, and back once released. */
let peekBase = 0
export function peek(pressure: number) {
  if (!pressure && !peekBase) return
  if (!peekBase) peekBase = zoom.target
  peekFrom(zoom, peekBase, pressure)
  if (!pressure) peekBase = 0
  moved(centre)
}

/** Listens on the page until the returned function is called. */
export function attachZoom(canvas: HTMLCanvasElement) {
  const playing = (e: Event) => e.target === canvas && game.phase === 'playing'

  let pinching: number | null = null // the fingers' distance, until every finger is up
  const onTouch = (e: TouchEvent) => {
    if (!playing(e)) return
    const fingers = e.targetTouches
    if (e.type === 'touchstart' && fingers.length >= 2 && pinching === null) {
      if (fingers.length > e.changedTouches.length) command({ type: 'cancel-press' }) // the engine got the first finger
      pinching = pinch(fingers[0], fingers[1]).distance
    }
    if (pinching === null) return
    if (e.type === 'touchend' || e.type === 'touchcancel') { // the engine releases its finger
      if (!fingers.length) pinching = null
      else if (fingers.length >= 2) pinching = pinch(fingers[0], fingers[1]).distance
      return
    }
    e.stopPropagation()
    if (fingers.length < 2) return
    const p = pinch(fingers[0], fingers[1])
    if (e.type === 'touchmove') zoomAt(p.distance / pinching, toFrame(p.x, p.y, view))
    pinching = p.distance
  }
  const onWheel = (e: WheelEvent) => {
    if (!playing(e)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.shiftKey) command({ type: 'wheel', up: (e.deltaY || e.deltaX) < 0 }) // browsers turn shift + wheel sideways
    else zoomAt(wheelFactor(e), toFrame(e.clientX, e.clientY, view))
  }
  const onKey = (e: KeyboardEvent) => {
    if (game.phase !== 'playing' || e.ctrlKey || e.altKey || e.metaKey || (e.target as HTMLElement).closest?.('input, textarea')) return
    if (e.key === '+' || e.key === '=') zoomAt(KEY_STEP, centre)
    if (e.key === '-') zoomAt(1 / KEY_STEP, centre)
  }
  const offFrame = onFrame((d) => {
    centre = [d[F.width] / 2, d[F.height] / 2]
    setRange(zoom, d[F.zoomMin], d[F.zoomMax], d[F.zoom])
    moved(anchor) // a smaller range (the screen turned) eases the zoom into it
  })

  const options = { capture: true, passive: false } // before SDL's listeners on the canvas
  const touches = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const
  for (const type of touches) addEventListener(type, onTouch, options)
  addEventListener('wheel', onWheel, options)
  addEventListener('keydown', onKey)
  return () => {
    for (const type of touches) removeEventListener(type, onTouch, options)
    removeEventListener('wheel', onWheel, options)
    removeEventListener('keydown', onKey)
    offFrame()
  }
}
