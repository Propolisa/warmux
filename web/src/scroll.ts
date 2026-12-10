// Brings a strip's selected item into view sideways, scrolling only the strip:
// unlike scrollIntoView, which also scrolls every ancestor (the menu jumps).
export function revealSelected(strip: HTMLElement | null | undefined, inline: 'center' | 'nearest') {
  const el = strip?.querySelector('[aria-selected="true"]')
  if (!strip || !el) return
  const box = el.getBoundingClientRect(), view = strip.getBoundingClientRect()
  const left = box.left - view.left, right = box.right - view.right
  const by = inline === 'center' ? (left + right) / 2 : left < 0 ? left : Math.max(right, 0)
  if (by) strip.scrollBy({ left: by })
}
