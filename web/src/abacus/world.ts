// The world as text (engine/src/web/text.cpp): everything rests on the cells
// of a grid and glides from one to the next, in CSS transitions as long as
// the thing's last step took, so that a steady move is a steady glide,
// however few frames the game itself manages. Positions are the world's, in
// cells; the view is the layer around them, gliding on its own.

/** What Module.onText is given (`things`: {id, kind, column, row, detail} each). */
export interface TextFrame { cells: Uint8Array | null; left: number; top: number; cols: number; rows: number; w: number; h: number; water: number; things: Int32Array }
/** Cells out of the view on each side (text.cpp). */
export const MARGIN = 2
/** The shortest and longest glide (ms): a rest before a step is no part of it. */
export const GLIDE = [40, 160] as const
/** A move farther than this many cells is a jump (a teleport, a new turn's view). */
const JUMP = 14

type Style = Pick<CSSStyleDeclaration, 'transform' | 'transition'>
/** One thing's place, in cells. */
export class Glider {
  private at: [number, number] | null = null
  private since = 0
  constructor(private style: Style) {}

  /** To a cell of `w` × `h` CSS px at time `now` (ms); at once after a `cut` or a jump. */
  to(column: number, row: number, w: number, h: number, now: number, cut = false) {
    const was = this.at
    if (was && was[0] === column && was[1] === row && !cut) return
    const far = !was || Math.hypot(column - was[0], row - was[1]) > JUMP
    const time = Math.round(Math.min(GLIDE[1], Math.max(GLIDE[0], now - this.since)))
    this.style.transition = cut || far ? 'none' : ['transform', `${time}ms`, 'linear'].join(' ')
    this.style.transform = `translate(${column * w}px, ${row * h}px)`
    this.at = [column, row]
    this.since = now
  }
}

type Listener = (f: TextFrame) => void
const listeners = new Set<Listener>()
export const textSink = (f: TextFrame) => listeners.forEach((l) => l(f))
export function onText(l: Listener) { listeners.add(l); return () => void listeners.delete(l) }

/** Spaces `el`'s monospace characters exactly `w` CSS px apart, whatever the font. */
export function fitCells(el: HTMLElement, w: number, h: number) {
  el.style.fontSize = `${h * 0.82}px`
  el.style.lineHeight = `${h}px`
  el.style.letterSpacing = '0px'
  const probe = Object.assign(document.createElement('span'), { textContent: '#'.repeat(50) })
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre'
  el.append(probe)
  const advance = probe.offsetWidth / 50
  probe.remove()
  el.style.letterSpacing = `${w - advance}px`
}
