// App state: the static catalog, persisted settings and last game setup, and
// navigation. Navigation is the URL hash, so the phone's back button works
// and the app runs from any static host (GitHub Pages).
import { computed, reactive, ref, watch } from 'vue'
import type { Catalog, Config, GameSetup, NetworkSetup, PlayerKind } from './engine/bridge'
import { readInvite, type Invite } from './invite'
import { remember, useAddress, watchServers } from './servers'
import { expectedCaps, type RendererCaps } from './render/layer3d/caps'
import { ABACUS } from './render/quality'
import { hud } from './hud/hud'
import { DEAD, icon, teamLook, textPicture } from './abacus/glyphs'
import { shaded } from './abacus/shade'

export const VIEWS = ['main', 'local', 'online', 'replay', 'options', 'help', 'credits', 'game'] as const
export type View = (typeof VIEWS)[number]

export function persisted<T extends object>(key: string, defaults: T): T {
  let saved = {}
  try { saved = JSON.parse(localStorage.getItem(key) ?? '{}') } catch { /* corrupt: use defaults */ }
  const state = reactive({ ...defaults, ...saved }) as T
  watch(state, () => localStorage.setItem(key, JSON.stringify(state)), { deep: true })
  return state
}

// Defaults of the engine's Config (game/config.cpp), except the "Quality"
// (graphics: Auto) and "Remastered" (render/quality.ts).
// Web only: the relay and how it was chosen (`relayAuto`, `relayKey`, `relayTs`: servers.ts), a controller's two sticks (move, aim) instead of one, keeping the
// screen awake (wake.ts), and whether the AI plays for us while we are away
// from a network game (network/away.h).
const savedRelayChoice = (() => { try { return 'relayAuto' in JSON.parse(localStorage.getItem('warmux.settings') ?? '{}') } catch { return false } })()
export const settings = persisted<Config & { relay: string; relayAuto: boolean; relayKey: string; relayTs: number; twoSticks: boolean; nickname: string; awake: boolean; aiStandIn: boolean }>('warmux.settings', {
  music: 50, effects: 50, musicOn: true, effectsOn: true, frequency: 44100, warnNewPlayer: true,
  language: '', // (system language)
  graphics: 'auto', remastered: true, maxFps: 50,
  wind: 100, multisky: true, energy: true, names: true,
  lefthanded: false, scrollOnBorder: false, scrollBorderSize: 50, wasd: false,
  relay: '', relayAuto: true, relayKey: '', relayTs: 0, twoSticks: false, nickname: '', awake: true, aiStandIn: false,
})
/** The public relay this build was made for (CI), else the page's own server (LAN, tunnel, host). */
export const DEFAULT_RELAY = import.meta.env.VITE_RELAY || location.origin
// Settings from before the server list: a relay typed then stays, and is remembered.
if (!savedRelayChoice && settings.relay) {
  settings.relayAuto = false
  remember(settings.relay)
}
// `?server=wss://relay.example` (the relay installer's QR code) wins over the saved
// relay and is remembered; then it leaves the address, so a reload or an app installed
// from it doesn't override a relay chosen later in the settings.
const serverParam = new URLSearchParams(location.search).get('server')
if (serverParam) {
  void useAddress(settings, serverParam, DEFAULT_RELAY)
  const url = new URL(location.href)
  url.searchParams.delete('server')
  history.replaceState(history.state, '', url)
}

export const setup = persisted<GameSetup>('warmux.setup', { map: 'random', mode: 'classic', teams: [] })

export const catalog = ref<Catalog | null>(null)

/** What the world renderer attached says it draws (null: none attached yet). */
export const renderer = ref<RendererCaps | null>(null)
/** Whether maps with 3D parts are drawn: the renderer's word, else what the settings promise. */
export const supports3d = computed(() =>
  (renderer.value ?? expectedCaps(settings.graphics, settings.remastered, typeof WebGL2RenderingContext !== 'undefined')).supports3dLayers)
/** The Abacus quality: every picture is text (abacus/glyphs.ts). */
export const abacus = computed(() => settings.graphics === ABACUS)
/** A team's place in the playing order: the match's, else the setup's, else the catalog's. Decides its colour as text. */
export function teamOrder(id: string): number {
  const at = [[...new Set(hud.labels.map((l) => l.team))], setup.teams.map((t) => t.id), catalog.value?.teams.map((t) => t.id) ?? []]
    .map((ids) => ids.indexOf(id)).find((i) => i >= 0)
  return at ?? 0
}
/** A picture as text; a flag is its team's fighter. */
export function written(path: string): string {
  const [, team, dead] = path.match(/^team\/([^/]+)\/(dead)?/) ?? []
  if (team) { const [glyph, color] = teamLook(teamOrder(team)); return textPicture([dead ? DEAD : glyph, color]) }
  return /help_/.test(path) ? shaded(picture(path)) : textPicture(icon(path))
}
// The catalog's own URLs (flags, previews) follow the quality wherever they are shown.
function writeCatalog(c: Catalog) {
  const text = (of: object, key: string, write: (url: string) => string) => {
    const url = (of as Record<string, unknown>)[key]
    if (typeof url === 'string') Object.defineProperty(of, key, { enumerable: true, get: () => (abacus.value ? write(url) : url) })
  }
  for (const t of c.teams) text(t, 'flag', () => written(['team', t.id, 'flag'].join('/')))
  for (const m of c.maps) text(m, 'preview', shaded)
}
// Every picture a menu can switch to (player kind, flag, map preview...) is
// fetched once while idle, so none is ever missing or late when it changes.
// The service worker then keeps them.
function warmArt(c: Catalog) {
  if (abacus.value) return // (none is shown)
  const idle = window.requestIdleCallback ?? setTimeout
  idle(() => Object.values(c.art).filter((u) => /\.(png|jpe?g|webp|svg)\?/.test(u)).forEach((u) => {
    const img = new Image()
    img.fetchPriority = 'low'
    img.src = u
  }))
}
export const catalogError = ref('')
fetch('catalog.json', { cache: 'no-cache' })
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`catalog.json: ${r.status}`))))
  .then((c: Catalog) => { writeCatalog(c); catalog.value = c; ensureTeams(c); warmArt(c) })
  .catch((e) => (catalogError.value = String(e)))

/** Absolute URL of original art (engine/data path), preferring the upscaled
 *  copy. Absolute, so it also works inside CSS custom properties. */
const picture = (path: string) => new URL(catalog.value?.art[path] ?? `assets/${path}`, document.baseURI).href
/** The same, as text under the Abacus quality (sounds are sounds). */
export const art = (path: string) => (abacus.value && !/\.ogg$/.test(path) ? written(path) : picture(path))
/** Portrait: the main picture drawn taller (more sky and meadow), for `.wx-scene.tall`. */
export const tallScene = `url(${new URL('hd/menu/background_main_tall.webp', document.baseURI).href})`

export const PLAYER_KINDS: PlayerKind[] = ['human', 'ai', 'ai_dumb', 'ai_strong']
export const MAX_TEAMS = 8

/** Fill / repair the saved team list against the catalog (2 teams: you vs. AI). */
function ensureTeams(c: Catalog) {
  const known = new Set(c.teams.map((t) => t.id))
  setup.teams = setup.teams.filter((t) => known.has(t.id))
  while (setup.teams.length < 2) addTeam(setup.teams.length ? 'ai' : 'human')
}
export function addTeam(player: PlayerKind = 'ai') {
  const used = new Set(setup.teams.map((t) => t.id))
  const team = catalog.value?.teams.find((t) => !used.has(t.id))
  if (team) setup.teams.push({ id: team.id, player, characters: 6, name: `Player ${setup.teams.length + 1}`, group: setup.teams.length })
}

/** Network block of the game being started (set by the Online screen). */
export const network = ref<NetworkSetup | undefined>()
/** An invite link just opened (invite.ts), for the Online screen to join. */
export const invite = ref<Invite | undefined>()
/** The saved replay to watch instead of a game (set by the Replay screen): its file and map;
 *  or a debug snapshot's replay (engine/snapshot.ts, base64). */
export const replayToWatch = ref<{ file?: string; snapshot?: string; map: string } | undefined>()

// ---- navigation -------------------------------------------------------------
const fromHash = (): View => {
  // An invite: its relay becomes the player's (as ?server=), and its key
  // leaves the address bar and the history at once.
  const found = readInvite(location.hash, DEFAULT_RELAY)
  if (found) {
    invite.value = found
    void useAddress(settings, found.relay, DEFAULT_RELAY) // remembered, as ?server=
    history.replaceState(null, '', '#online')
    return 'online'
  }
  const v = location.hash.slice(1) as View
  return VIEWS.includes(v) && v !== 'game' ? v : 'main' // a game can't be resumed by URL
}
export const view = ref<View>(fromHash())
watchServers(settings)
addEventListener('hashchange', () => { view.value = location.hash === '#game' ? 'game' : fromHash() })
export const go = (v: View) => { location.hash = v === 'main' ? '' : v }
