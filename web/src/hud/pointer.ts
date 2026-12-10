// The pointer over the world (interface/mouse.cpp Mouse::Draw), as the
// canvas' CSS cursor: the original art of cursors.xml with its hotspot (the
// catalog's `cursors`), the system pointer for the standard one, none while
// the engine hides it (walking). The engine reports it (`pointer` event); the
// canvas reads --wx-cursor with !important, over SDL's own inline cursor.
import type { Catalog } from '../engine/bridge'

/** The CSS cursor for the engine's pointer `name` ('' when the standard one). */
export function pointerCss(name: string, cursors: Catalog['cursors'] | undefined, url: (path: string) => string): string {
  if (name === 'none') return 'none'
  const c = name ? cursors?.[name] : undefined
  return c ? `url("${url(c.file)}") ${c.x} ${c.y}, auto` : ''
}

export function applyPointer(css: string, style = document.documentElement.style) {
  if (css) style.setProperty('--wx-cursor', css)
  else style.removeProperty('--wx-cursor')
}
