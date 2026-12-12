// Debug snapshots: a bug report's game in one JSON file, which another page
// opens to see it as the player did (docs/ARCHITECTURE.md "Debug snapshots").
// The game is the engine's own recording so far (Replay::SaveReplay: version,
// map, teams, rules, seed, every action run), played to the same game time,
// paused there, with the same view (centre and zoom); beside it what changes
// the drawing (the settings, the screen, the browser, the GPU), the session's
// log and a screenshot of the world.
//
// Saved by "Download debug snapshot" (the pause menu, the touch controls'
// "more" sheet); opened by ?snapshot=<url> or by dropping the file on the
// page (not during a game). web/scripts/snapshot.mjs opens one headless.
import { watch } from 'vue'
import { game, useEngine } from './session'
import type { Config, SnapshotView } from './bridge'
import type { RendererCaps } from '../render/layer3d/caps'
import { catalog, go, network, renderer, replayToWatch, settings, view } from '../store'
import { logText } from '../log'

export const FORMAT = 'warmux-snapshot'

export interface Snapshot {
  format: typeof FORMAT; version: 1
  /** When, the page's build, the engine's, the page's address. */
  created: string; build: string; engine: string; url: string
  /** The game: its map, time and view, and its replay (a .wrf file, base64). */
  game: SnapshotView & { replay: string }
  /** The settings, but the player's name and relay. */
  settings: Partial<typeof settings>
  /** The page's size (CSS px), pixel ratio, touch, browser, GPU, the "Quality" level in effect (Auto's choice) and what the world renderer draws. */
  device: { viewport: [number, number]; dpr: number; touch: boolean; userAgent: string; gpu: string | null; quality: Config['graphics'] | null; renderer: RendererCaps | null }
  log: string
  /** The canvases as shown (a JPEG data URL), null if no frame came. */
  screenshot: string | null
}

/** The settings an opened snapshot applies (and keeps): those that change the drawing ("Quality": the level it had). */
const DRAWING: (keyof Config)[] = ['graphics', 'remastered', 'multisky', 'wind', 'energy', 'names']

/** Bytes as base64 (in pieces: an argument list has a size limit). */
export function toBase64(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** "warmux-<map>-<m>m<ss>s-<yyyymmdd>-<hhmmss>.json": what and when, in the game and in the day. */
export function snapshotName(map: string, time: number, at: Date) {
  const pad = (n: number) => String(n).padStart(2, '0'), s = Math.floor(time / 1000)
  const day = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
  return `warmux-${map.replace(/[^\w-]+/g, '_')}-${Math.floor(s / 60)}m${pad(s % 60)}s-${day}.json`
}

/** A snapshot file's contents, or an error saying why it is none. */
export function parseSnapshot(text: string): Snapshot {
  const s = JSON.parse(text) as Snapshot
  if (s?.format !== FORMAT || s.version !== 1 || typeof s.game?.replay !== 'string') throw new Error('not a warmux debug snapshot (version 1)')
  return s
}

const touch = () => matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0
function gpu() {
  const gl = document.createElement('canvas').getContext('webgl')
  const info = gl?.getExtension('WEBGL_debug_renderer_info')
  const name = gl && info ? `${gl.getParameter(info.UNMASKED_VENDOR_WEBGL)} / ${gl.getParameter(info.UNMASKED_RENDERER_WEBGL)}` : null
  gl?.getExtension('WEBGL_lose_context')?.loseContext()
  return name
}
// The engine's canvas and the world renderer's over it, as composed on the page.
function screenshot() {
  const under = document.getElementById('canvas') as HTMLCanvasElement
  const out = Object.assign(document.createElement('canvas'), { width: under.width, height: under.height })
  const g = out.getContext('2d')!
  for (const c of [under, ...document.querySelectorAll<HTMLCanvasElement>('canvas.wx-world')])
    if (c.style.visibility !== 'hidden') g.drawImage(c, 0, 0, out.width, out.height)
  return out.toDataURL('image/jpeg', 0.85)
}

/** Saves the game as it is now as a debug snapshot (a download). */
export async function downloadSnapshot() {
  const engine = await useEngine()
  const taken = await engine.snapshot()
  if (!taken) return console.warn('[warmux] snapshot: this game is not recorded')
  // Read in the task that drew the next frame: then the canvases still hold it.
  const shot = await Promise.race([engine.frame().then(screenshot), new Promise<null>((resolve) => setTimeout(resolve, 1000, null))])
  const { replay, quality, ...moment } = taken
  const { nickname: _, relay: __, ...kept } = settings
  const snapshot: Snapshot = {
    format: FORMAT, version: 1,
    created: new Date().toISOString(), build: `${__BUILD__.commit} (${__BUILD__.time})`, engine: catalog.value?.version ?? '?', url: location.href,
    game: { ...moment, replay: toBase64(replay) },
    settings: kept,
    device: { viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, touch: touch(), userAgent: navigator.userAgent, gpu: gpu(), quality, renderer: renderer.value },
    log: logText([], [network.value?.password]),
    screenshot: shot,
  }
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([JSON.stringify(snapshot)], { type: 'application/json' })),
    download: snapshotName(moment.map, moment.time, new Date()),
  })
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

/** Plays a snapshot's game to its moment, paused there; then <html data-snapshot="ready"
 *  data-snapshot-time="the game time shown, ms"> (or data-snapshot="failed"). */
export function openSnapshot(s: Snapshot) {
  if (catalog.value && s.engine !== catalog.value.version) console.warn('[warmux] snapshot of engine', s.engine, 'here', catalog.value.version)
  for (const k of DRAWING) if (k in s.settings) Object.assign(settings, { [k]: s.settings[k] })
  if (s.device.quality) settings.graphics = s.device.quality
  replayToWatch.value = { map: s.game.map, snapshot: s.game.replay }
  delete document.documentElement.dataset.snapshot
  go('game')
  const stop = watch(() => game.phase, async (phase) => {
    if (phase === 'loading') return
    stop()
    if (phase === 'playing') document.documentElement.dataset.snapshotTime = String(await (await useEngine()).seek(s.game))
    document.documentElement.dataset.snapshot = phase === 'playing' ? 'ready' : 'failed'
  })
}

const open = (text: Promise<string>) => text.then((t) => openSnapshot(parseSnapshot(t))).catch((err) => console.warn('[warmux] snapshot:', err))
const param = new URLSearchParams(location.search).get('snapshot')
if (param) open(fetch(param).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`${param}: ${r.status}`)))))
addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() })
addEventListener('drop', (e) => {
  const file = e.dataTransfer?.files[0]
  if (!file) return
  e.preventDefault() // (else the browser opens the file)
  if (view.value !== 'game') open(file.text())
})
