// State of the in-game HUD (GameHud.vue, WeaponsMenu.vue), fed by the engine's
// `hud`, `hud-time` and `weapons-menu` events (engine/src/web/hud.cpp), and the
// rectangle the HUD covers, for the controls that must stay clear of it.
import { reactive } from 'vue'
import type { Hud, HudTime, LabelInfo, Overlay, ReplayState, WeaponsMenuState } from '../engine/bridge'
import { sink } from './frame'

export const hud = reactive({
  bar: null as Hud | null,
  time: null as HudTime | null,
  menu: { open: false } as WeaponsMenuState,
  /** Messages, help, minimap... (WorldOverlay.vue); `labels`: the characters, for the per-frame data. */
  overlay: null as Overlay | null,
  labels: [] as LabelInfo[],
  /** The replay toolbar (ReplayBar.vue); null out of replays. */
  replay: null as ReplayState | null,
  /** The top of the touch controls on the right (CSS px; Infinity: none):
   *  the minimap, in the top right corner, shrinks to stay above them. */
  controlsTop: Infinity,
  /** What the HUD covers, in CSS px of the page (#app); zero when nothing is shown.
   *  Also on :root as --hud-rect-{left,top,width,height} and --hud-clear (see publishRect). */
  rect: { left: 0, top: 0, width: 0, height: 0 },
  /** The bar sits at the top of the screen (barOnTop), not the bottom. */
  top: false,
  /** The player hid the bar (Toggle interface): it stays hidden until they show it. */
  hidden: false,
})

export function resetHud() {
  Object.assign(hud, { bar: null, time: null, menu: { open: false }, overlay: null, labels: [], replay: null, top: false, hidden: false })
  sink.reset()
}

/** The HUD's rectangle, published for other controls: `hud.rect` and CSS
 *  variables on :root. --hud-clear is the room a bottom-anchored control
 *  must leave under it (from the bottom of the page to the HUD's top). */
export function publishRect(rect: { left: number; top: number; width: number; height: number }, pageHeight: number) {
  hud.rect = rect
  const style = document.documentElement.style
  for (const k of ['left', 'top', 'width', 'height'] as const) style.setProperty(`--hud-rect-${k}`, `${Math.round(rect[k])}px`)
  style.setProperty('--hud-clear', `${Math.max(0, Math.round(rect.height && !hud.top ? pageHeight - rect.top : 0))}px`)
}

/** Whether the bar belongs at the top of a touch screen: while the view is
 *  zoomed well out and the map's bottom edge shows (`edge`: its height on the
 *  page, CSS px), which the bar at the bottom would cover; back down once
 *  either is clearly no longer so. Only the view decides, never the bar's own
 *  size or place, and the gap between the thresholds keeps it from flipping. */
export function barOnTop(top: boolean, edge: number, height: number, zoom: number, zoomMin: number): boolean {
  const out = zoomMin >= 1 ? 0 : (zoom - zoomMin) / (1 - zoomMin) // 0: as far out as it goes, 1: the usual view
  const below = edge - height // from the page's bottom to the map's bottom edge (≤ 0: it shows)
  return top ? out < 0.6 && below < height * 0.15 : out < 0.4 && below <= 2
}

type RGB = [number, number, number]
// graphism.xml energy_bar colors; EnergyBar interpolates between them (0% has the 16% color).
const ENERGY: [number, RGB][] = [
  [0, [164, 0, 0]], [33, [196, 80, 0]], [50, [228, 166, 0]], [67, [104, 170, 0]], [84, [42, 128, 21]], [100, [21, 100, 136]],
]
const mix = (a: RGB, b: RGB, f: number) => a.map((v, i) => Math.round(v + (b[i] - v) * f)) as RGB
const css = ([r, g, b]: RGB) => `rgb(${r} ${g} ${b})`

/** EnergyBar::Actu's color for `percent` (0-100). */
export function energyColor(percent: number): string {
  const p = Math.max(0, Math.min(100, percent))
  const i = Math.max(1, ENERGY.findIndex(([v]) => p <= v))
  const [v0, c0] = ENERGY[i - 1], [v1, c1] = ENERGY[i]
  return css(mix(c0, c1, (p - v0) / (v1 - v0)))
}

/** The wind bar's color (graphism.xml wind_color_min/max, by |wind| of 100). */
export function windColor(wind: number): string {
  return css(mix([114, 206, 13], [156, 9, 9], Math.min(100, Math.abs(wind)) / 100))
}

/** Weapons menu layout (WeaponsMenu::AddWeapon): categories 1-5 are rows of
 *  the weapons panel, 6-7 columns of the tools panel, each in the engine's order. */
export function menuGrid<T extends { category: number }>(weapons: T[]) {
  const rows: T[][] = [[], [], [], [], []]
  const tools: T[][] = [[], []]
  for (const w of weapons) {
    if (w.category >= 1 && w.category <= 5) rows[w.category - 1].push(w)
    else if (w.category === 6 || w.category === 7) tools[w.category - 6].push(w)
  }
  return { rows, tools }
}
