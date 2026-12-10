// Spatial navigation for the menus with a controller (or anything that gives
// directions): focus moves to the nearest control on screen in the pushed
// direction, A clicks it, B clicks the menu's way back. Screens need no code of
// their own: a dialog (role="dialog", or data-pad-scope) is a layer over the
// rest, and navigation stays in the topmost one shown; B presses its
// data-pad-back (Cancel, Back to battle, Close), else sends it Escape.
// The first push focuses the layer's current item (aria-current, selected).
// Spin buttons keep their own left/right (value), as from the keyboard.

export type Dir = 'up' | 'down' | 'left' | 'right'
export interface Box { left: number; top: number; right: number; bottom: number }

/** Index of the box to go to from `from` toward `dir`, -1 if none: the
 *  smallest gap in that direction, plus twice the sideways offset of boxes
 *  that are not in line with it. */
export function pick(from: Box, dir: Dir, boxes: Box[]): number {
  const horizontal = dir === 'left' || dir === 'right'
  const forward = dir === 'right' || dir === 'down' ? 1 : -1
  const [start, end, side0, side1] = horizontal ? ['left', 'right', 'top', 'bottom'] as const : ['top', 'bottom', 'left', 'right'] as const
  const center = (b: Box) => (b[start] + b[end]) / 2
  let best = -1, bestScore = Infinity
  boxes.forEach((b, i) => {
    if (forward * (center(b) - center(from)) <= 1) return // not ahead
    const gap = Math.max(0, forward > 0 ? b[start] - from[end] : from[start] - b[end])
    const offset = Math.max(0, b[side0] - from[side1], from[side0] - b[side1])
    const score = gap + 2 * offset + 0.01 * Math.abs(center(b) - center(from))
    if (score < bestScore) [best, bestScore] = [i, score]
  })
  return best
}

const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]'
const shown = (el: Element) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true })

const LAYER = '[data-pad-scope], [role="dialog"], [role="alertdialog"]'
/** The layer navigation stays in: the topmost dialog shown, else the page. */
export function scope(): HTMLElement {
  return [...document.querySelectorAll<HTMLElement>(LAYER)].filter(shown).pop() ?? document.body
}
export const hasScope = () => scope() !== document.body

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) =>
    el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.tagName !== 'CANVAS' && shown(el) // the game's canvas takes keys, not focus moves
    && !el.parentElement?.closest('[role="spinbutton"]') && !el.closest('[aria-hidden="true"]'))
}

function focus(el: HTMLElement) {
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/** The focused control of the layer, if any. */
function current(root: HTMLElement): HTMLElement | null {
  const el = document.activeElement as HTMLElement | null
  return el && el !== document.body && root.contains(el) && shown(el) ? el : null
}

/** Moves the focus toward `dir`; the first push only shows where it is. */
export function navigate(dir: Dir, root = scope()) {
  const from = current(root)
  const items = focusables(root)
  if (!from) {
    const first = items.find((el) => el.matches('[aria-current]:not([aria-current="false"]), [aria-selected="true"]')) ?? items[0]
    return first && focus(first)
  }
  if (from.role === 'spinbutton' && (dir === 'left' || dir === 'right')) {
    from.dispatchEvent(new KeyboardEvent('keydown', { key: dir === 'left' ? 'ArrowLeft' : 'ArrowRight', bubbles: true }))
    return
  }
  const others = items.filter((el) => el !== from)
  const next = others[pick(from.getBoundingClientRect(), dir, others.map((el) => el.getBoundingClientRect()))]
  if (next) focus(next)
}

/** A: presses the focused control (or shows the focus first). */
export function activate(root = scope()) {
  const el = current(root)
  if (el) el.click()
  else navigate('down', root)
}

/** B: the layer's way back, else Escape to it (dialogs close on it). */
export function back(root = scope()) {
  const el = [...root.querySelectorAll<HTMLElement>('[data-pad-back]')].filter(shown).pop()
  if (el) el.click()
  else if (root !== document.body) (current(root) ?? root).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

/** LB/RB: the previous/next tab of the layer's tabs. */
export function switchTab(step: number, root = scope()) {
  const tabs = [...root.querySelectorAll<HTMLElement>('[role="tab"]')].filter(shown)
  const i = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true')
  const next = tabs[i + step]
  if (i >= 0 && next) { next.click(); focus(next) }
}
