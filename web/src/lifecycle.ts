// The app leaving the foreground and coming back: another app or the home
// screen on a phone, a locked screen, another tab. The page is then hidden,
// hidden and kept for later (pagehide, the back-forward cache), or frozen.
// Whoever has something to hold meanwhile (the game, its sound, the canvas'
// size) registers here, and gets everything back in order on return. Nothing
// else is sent: no key, no menu.
import { reactive } from 'vue'

type Hooks = { hide(): void; show(): void }
const hooks = new Set<Hooks>()

/** Whether the page is away (hidden, kept or frozen). */
export const page = reactive({ hidden: typeof document !== 'undefined' && document.hidden })

/** Calls `hide` whenever the page goes away (now, if it is), `show` when it is back. Returns the unregistration. */
export function onLifecycle(h: Hooks): () => void {
  hooks.add(h)
  if (page.hidden) h.hide()
  return () => hooks.delete(h)
}

function set(hidden: boolean) {
  if (hidden === page.hidden) return
  page.hidden = hidden
  for (const h of hooks) hidden ? h.hide() : h.show()
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => set(document.hidden))
  addEventListener('pagehide', () => set(true))
  addEventListener('pageshow', () => set(document.hidden))
  document.addEventListener('freeze', () => set(true))
  document.addEventListener('resume', () => set(document.hidden))
}
