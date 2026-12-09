// Window Controls Overlay (installed PWA on desktop): where the OS leaves us
// the title bar, if anywhere. One reactive rect, mirrored into CSS variables
// (--titlebar-h is 0px when there is no overlay), so every layout and the
// canvas reflow when the user collapses or expands the overlay.
// `?wco=1` fakes an overlay for visual checks.
import { reactive } from 'vue'

export interface TitlebarRect { visible: boolean; x: number; y: number; width: number; height: number }
interface Overlay extends EventTarget { visible: boolean; getTitlebarAreaRect(): DOMRect }
interface Win {
  navigator: { windowControlsOverlay?: Overlay }
  matchMedia(q: string): { matches: boolean; addEventListener(t: 'change', f: () => void): void }
  location: { search: string }
  innerWidth: number
  addEventListener(t: 'resize', f: () => void): void
}

export function createTitlebar(win: Win): TitlebarRect {
  const bar = reactive<TitlebarRect>({ visible: false, x: 0, y: 0, width: 0, height: 0 })
  const overlay = win.navigator.windowControlsOverlay
  const fake = new URLSearchParams(win.location.search).has('wco')
  const mode = win.matchMedia('(display-mode: window-controls-overlay)')
  function update() {
    if (fake) return Object.assign(bar, { visible: true, x: 0, y: 0, width: win.innerWidth - 138, height: 33 })
    const on = !!overlay?.visible && mode.matches
    const r = on ? overlay!.getTitlebarAreaRect() : { x: 0, y: 0, width: 0, height: 0 }
    Object.assign(bar, { visible: on && r.height > 0, x: r.x, y: r.y, width: r.width, height: r.height })
  }
  overlay?.addEventListener('geometrychange', update)
  mode.addEventListener('change', update)
  if (fake) win.addEventListener('resize', update)
  update()
  return bar
}

export const titlebar = createTitlebar(window as unknown as Win)

/** Expose the rect to CSS (see tokens.css). */
export function bindTitlebarCss(bar: TitlebarRect, style: CSSStyleDeclaration) {
  style.setProperty('--titlebar-h', `${bar.visible ? bar.y + bar.height : 0}px`)
  style.setProperty('--titlebar-x', `${bar.x}px`)
  style.setProperty('--titlebar-w', `${bar.width}px`)
}
