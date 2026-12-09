import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

// titlebar.ts reads `window` when imported; give it a minimal one first.
Object.assign(globalThis, { window: { navigator: {}, matchMedia: () => ({ matches: false, addEventListener() {} }), location: { search: '' }, innerWidth: 1280, addEventListener() {} } })
const { createTitlebar } = await import('./titlebar')

function fakeWindow(visible: boolean, rect = { x: 0, y: 0, width: 1100, height: 32 }) {
  const overlay = Object.assign(new EventTarget(), { visible, getTitlebarAreaRect: () => rect as DOMRect })
  const media = { matches: visible, listeners: [] as (() => void)[], addEventListener(_: string, f: () => void) { this.listeners.push(f) } }
  const win = { navigator: { windowControlsOverlay: overlay }, matchMedia: () => media, location: { search: '' }, innerWidth: 1280, addEventListener() {} }
  return { win, overlay, media, rect }
}

describe('window controls overlay', () => {
  it('reports the title bar area when the overlay is on', () => {
    const { win } = fakeWindow(true)
    expect(createTitlebar(win)).toMatchObject({ visible: true, width: 1100, height: 32 })
  })

  it('follows collapse / expand (geometrychange) and display-mode changes', async () => {
    const { win, overlay, media } = fakeWindow(true)
    const bar = createTitlebar(win)
    overlay.visible = false
    overlay.dispatchEvent(new Event('geometrychange'))
    await nextTick()
    expect(bar.visible).toBe(false)
    expect(bar.height).toBe(0)
    overlay.visible = true
    media.matches = false // left WCO display mode (e.g. app opened in a tab)
    media.listeners.forEach((f) => f())
    expect(bar.visible).toBe(false)
    media.matches = true
    media.listeners.forEach((f) => f())
    expect(bar).toMatchObject({ visible: true, height: 32 })
  })

  it('is off without the API', () => {
    const { win } = fakeWindow(false)
    expect(createTitlebar({ ...win, navigator: {} }).visible).toBe(false)
  })
})
