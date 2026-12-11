// Labels over the characters (WorldOverlay.vue) near the top of the screen.
// The engine draws them where their character is, clipped by the frame's
// edge; on the page, controls sit over the world there too (the minimap, the
// pause and touch buttons), so a label is held under the edge and under
// those controls while its character is below them, and fades out while its
// character is behind one.

export interface Rect { top: number; bottom: number; left: number; right: number }

/** How far down (CSS px) a label must move to stay readable, or null to fade
 *  it out (its character is behind a control). `head`: its head's top
 *  (Infinity: never behind one), `top` .. `bottom`, `left` .. `right`: the
 *  label's box, in page px. */
export function labelShift(head: number, top: number, bottom: number, left: number, right: number, safe: number, rects: Rect[]): number | null {
  let dy = 0
  const min = safe + 2
  if (top < min && head >= min) dy = min - top // under the top edge, while the character shows
  for (const r of rects) {
    if (left >= r.right || right <= r.left || top + dy >= r.bottom || bottom + dy <= r.top) continue
    if (head < r.bottom) return null // the character is behind it
    dy = r.bottom + 2 - top
  }
  return dy
}
