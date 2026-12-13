// Presses on the battlefield that the page keeps from the engine, which gets
// them from SDL's listeners on the canvas (and its mouseup on the document):
// listeners on the window, capturing, come first.
import { F, character, lastFrame, LABEL, view } from '../hud/frame'

const PRESS = ['pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'mousedown', 'mousemove', 'mouseup'] as const
const capture = { capture: true, passive: false }

/** From its pointerdown on, nothing of this press reaches the engine (no shot, aim, pan or click). */
export function swallow(down: PointerEvent) {
  down.stopPropagation()
  const last = down.pointerType === 'touch' ? 'touchend' : 'mouseup'
  let timer = 0
  const end = () => { clearTimeout(timer); for (const type of PRESS) removeEventListener(type, stop, capture) }
  function stop(e: Event) {
    e.stopPropagation()
    if (e.type.startsWith('touch') && e.cancelable) e.preventDefault() // nor the mouse events a touch makes
    if (e.type === last || e.type === 'touchcancel' || e.type === 'pointercancel') end()
    else if (e.type === 'pointerup') timer = setTimeout(end, 500) // in case its last event never comes
  }
  for (const type of PRESS) addEventListener(type, stop, capture)
}

/** Whether a page point (CSS px) is on a living character (the last frame's:
 *  its head's top centre, the body under it). */
export function onCharacter(x: number, y: number): boolean {
  const d = lastFrame
  if (!d) return false
  const k = view.scale * d[F.zoom] // CSS px per world pixel
  for (let i = 0; i < d[F.characters]; i++) {
    const c = character(d, i)
    if (c.flags & LABEL.dead || !(c.flags & LABEL.minimap)) continue
    const cx = view.left + c.x * view.scale, top = view.top + c.y * view.scale
    if (Math.abs(x - cx) <= Math.max(22, 16 * k) && y >= top - 12 && y <= top + Math.max(44, 34 * k)) return true
  }
  return false
}
