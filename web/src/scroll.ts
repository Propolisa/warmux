// Brings a list's selected item into view, scrolling only the list (a strip
// sideways, a grid down): unlike scrollIntoView, which also scrolls every
// ancestor (the menu jumps).
export function revealSelected(list: HTMLElement | null | undefined, at: 'center' | 'nearest') {
  const el = list?.querySelector('[aria-selected="true"]')
  if (!list || !el) return
  const box = el.getBoundingClientRect(), view = list.getBoundingClientRect()
  const by = (start: number, end: number) => at === 'center' ? (start + end) / 2 : start < 0 ? start : Math.max(end, 0)
  const left = by(box.left - view.left, box.right - view.right), top = by(box.top - view.top, box.bottom - view.bottom)
  if (left || top) list.scrollBy({ left, top })
}
