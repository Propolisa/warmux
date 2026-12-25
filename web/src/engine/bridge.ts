// JS side of the engine contract (docs/ARCHITECTURE.md, "JS ↔ engine bridge").
// The wasm module exports wx_catalog / wx_set_config / wx_start_game /
// wx_command (JSON strings in and out) and reports back through
// Module.onEngineEvent(type, json). The mock engine implements the same
// Engine interface so every screen works without the wasm build.

import { download, engineUrl, getManifest, instantiate, type Manifest } from './loader'
import { F, sink } from '../hud/frame'
import { textSink } from '../abacus/world'
import { ABACUS, AUTO, LEVELS, TOASTER, TOASTER_CONFIG, quality, refreshRate, thrift, type Graphics, type Level, type Quality } from '../render/quality'
import type { Jump, JumpAction } from '../touch/jumps'
import { capsOf, NO_CAPS, type RendererCaps } from '../render/layer3d/caps'
import { onLifecycle, page } from '../lifecycle'
import { seatDigest } from '../invite'

export interface Team { id: string; name: string; characters: string[]; flag: string | null }
export interface MapInfo {
  id: string; name: string; preview: string | null
  author: { name: string | null; nickname: string | null; country: string | null }
  water: string | null; mines: number
  /** It has 3D parts (render/layer3d/contract.ts): offered where the renderer draws them, else played flat. */
  needs3d: boolean
}
export interface GameMode extends GameRules { id: string; maxTeams: number; nbCharacters: number }
/** `key`: the engine's key name ("" for none), as in its config files. */
export interface KeyBinding { key: string; action: string; shift?: boolean; control?: boolean; alt?: boolean }
export interface Catalog {
  version: string
  art: Record<string, string>
  teams: Team[]; maps: MapInfo[]; gameModes: GameMode[]; keyBindings: KeyBinding[]
  weaponIcons: Record<string, string> // weapon id -> engine/data path
  cursors: Record<string, { file: string; x: number; y: number }> // cursors.xml: pointer name -> engine/data path, hotspot
  actions: { action: string; label: string; arg?: number }[] // key binding rows, label a msgid
  keyNames: string[] // the engine's key names
  languages: { code: string; name: string }[]
  credits: { title: string; sections: { title: string; people: { name: string; nickname: string | null; description: string | null; country: string | null }[] }[] }[]
}

export type PlayerKind = 'human' | 'ai' | 'ai_dumb' | 'ai_strong'
export interface TeamSetup { id: string; player: PlayerKind; characters: number; name: string; group: number }
/** `nickname`: the player's name for the others (the engine's default player and team player names);
 *  `password`: the room's key (invite.ts roomKey), never the password typed. */
/** `seat`: this player's token for the room (invite.ts seatToken): a running game takes it back to its teams. */
/** `takeover`: host an abandoned room under its name (server/protocol.js, "Activity"). */
export interface NetworkSetup { relay: string; role: 'host' | 'join'; room: string; password?: string; nickname?: string; seat?: string; takeover?: boolean }
/** The network lobby (web/lobby.cpp, NetworkMenu): `master` starts the game and
 *  picks the map and `mode` with its `rules`; a client validates (`waiting` until the master starts).
 *  `teams`: every player's teams; `choices`: the teams one may switch to;
 *  `maps`: what the master may pick; `maxTeams` per player. */
export interface Lobby {
  master: boolean; server: boolean; waiting: boolean; mode: string; rules: ModeConfig; room: RoomOptions; maxTeams: number
  teams: LobbyTeam[]; choices: string[]; map: string; maps: string[]
  players: LobbyPlayer[]; chat: { text: string; color: string }[]
}
export interface LobbyTeam { id: string; name: string; player: string; group: number; characters: number; ai: string; local: boolean }
export interface LobbyPlayer { id: number; name: string; ready: boolean; master: boolean; me: boolean; teams: string[] }
/** The room's options (network/away.h): wait for away players, `timeout` minutes at most (0: as long as they are away),
 *  `ai`: then the AI plays for them (else their own choice, `stand-in`, decides; else their teams sit out). */
export interface RoomOptions { wait: boolean; timeout: number; ai: boolean }
/** Players away from the network game (network/away.cpp): `alone`, the host waits alone in a
 *  match it started alone for a rival to join (no frame, no clock); `for` ms so far,
 *  `out` once their teams sit out (no longer waited for), `ai` once the AI plays
 *  them, `left` a player who left whose teams the AI plays on. */
export interface Away { wait: boolean; timeout: number; alone?: boolean; players: { id: number; name: string; team: string; for: number; out: boolean; ai: boolean; left: boolean }[] }
/** A ballot of a vote to kick `target` out (web/src/engine/vote.ts). */
export interface Ballot { voter: number; kind: 'start' | 'yes' | 'no' | 'kicked' | 'kept'; target: number }
/** Game mode editor values (game_mode_editor.cpp), overriding the mode's file. */
export interface GameRules {
  rules: string; turnDuration: number; characterSwitching: string; initialEnergy: number
  maxEnergy: number; deathModeDelay: number; deathModeDamage: number; gravity: number
}
/** Weapon settings of the Game tab (WeaponCfgBox): ammo and setting values by weapon id. */
export type WeaponRules = Record<string, Record<string, number>>
export interface GameSetup {
  map: string; mode: string; rules?: GameRules & { weapons?: WeaponRules }; teams: TeamSetup[]; network?: NetworkSetup
  /** A saved replay (ReplayFile.file) to play instead; `map` is then its map. */
  replay?: string
  /** Or a debug snapshot's replay (engine/snapshot.ts), base64. */
  snapshot?: string
}
/** A saved replay (wx_replays, ReplayMenu): `date` in seconds since 1970, `duration` in ms;
 *  `playable`: recorded by this engine version (LoadReplay refuses others). */
export type ReplayFile = { file: string } & (
  | { valid: true; version: string; playable: boolean; date: number; duration: number; comment: string; map: string; teams: string[] }
  | { valid: false; error: string })

/** Options menu values (options_menu.cpp); `graphics` (the "Quality") and `remastered` are the page's (render/quality.ts). */
export interface Config {
  music: number; effects: number; musicOn: boolean; effectsOn: boolean; frequency: number; warnNewPlayer: boolean
  language: string; graphics: Graphics; remastered: boolean; maxFps: number
  wind: number; multisky: boolean; energy: boolean; names: boolean
  lefthanded: boolean; scrollOnBorder: boolean; scrollBorderSize: number
  /** WASD move and aim as the arrows; Q opens the weapons menu, T the chat (keyboard.cpp). */
  wasd: boolean
}

/** Teams editor entry (team/custom_team.cpp): head commander and 10 character names. */
export interface CustomTeam { name: string; characters: string[] }
/** Engine-side data (wx_catalog): what the player created, as opposed to the static catalog. */
export interface LiveCatalog { gameModes: string[]; customTeams: CustomTeam[]; keys: KeyBinding[] }
export interface WeaponSetting { name: string; value: number; min: number; bool: boolean }
export interface WeaponConfig { id: string; name: string; ammo: number; settings: WeaponSetting[] }
export interface ModeConfig extends GameRules { weapons: WeaponConfig[] }

export interface TeamResult { id: string; name: string; energy: number; alive: boolean }
/** `recorded`: the game's replay can be saved (save-replay); `replay`: a replay was watched. */
export interface Results { winner: string | null; teams: TeamResult[]; recorded?: boolean; replay?: boolean }

/** Engine → UI events (`stage` from the module loader, the rest from the engine). */
export interface EngineEvents {
  ready: void
  /** The world renderer attached (the GPU's, else the software one): what it can draw. */
  renderer: RendererCaps
  'game-started': void
  'game-over': Results
  quit: void
  error: { message: string }
  /** A network game: connected (the lobby follows), error (could not connect:
   *  `message`), disconnected (`message`: left, by the player's choice,
   *  host-left, a client's host closed the game, desync, out of sync too
   *  often, or lost), migrating (its host left: `message` host, we host the
   *  room again, or join, its heir; rejoin, its host came back after it
   *  dropped; resync, we take the match again from the host), resyncing (our
   *  game went out of sync), host-away, host-back (the host's link went
   *  silent, it may be back, or spoke again: web_socket.js), room-idle (no
   *  one did anything in the room for a while: `message`, the relay's notice,
   *  `{ lastActive, abandonAt, now }` by its clock), room-closed (deleted, or taken over). */
  net: { state: 'connected' | 'error' | 'disconnected' | 'migrating' | 'resyncing' | 'host-away' | 'host-back' | 'room-idle' | 'room-closed'; message?: string }
  /** The network lobby, on change, while it runs. */
  lobby: Lobby
  /** A network game's map whose pack must be mounted (Engine.mountMap) before it loads. */
  'need-map': { id: string }
  /** A music track whose pack the bridge mounts (then music-loaded); handled there. */
  'need-music': { file: string }
  /** A player left the network game (`name`: as the engine names them). */
  'peer-left': { name: string }
  /** The match's players, on change (they leave and come back). */
  players: { players: LobbyPlayer[] }
  /** How many teams this newcomer may join the running match with, on change (0: none). */
  join: { max: number }
  /** Who is away from the network game, on change (an empty list once nobody is). */
  away: Away
  /** A ballot of a vote to kick a player out, ours included. */
  vote: Ballot
  /** The game waits in an in-game menu until `resume` or `quit`. */
  menu: { name: 'pause' | 'help' | 'options' }
  /** Boot phases after the downloads: unpacking the core data, then the engine starting (until `ready`). */
  stage: { name: 'unpack' | 'start' }
  /** One of the game's own loading steps (LoadingScreen), until game-started. */
  loading: { step: number; steps: number; label: string }
  /** In game, on change: whether a local human plays now, the active weapon,
   *  whether the weapons menu is open, and the size of the engine's bottom bar
   *  (fractions of the screen); null out of game. */
  turn: Turn | null
  /** In game, on change: total energy of the local players' teams (-1 out of game). */
  energy: { value: number }
  /** The bottom bar's state (hud/GameHud.vue), on change; null out of game. */
  hud: Hud | null
  /** The bar's clocks, at most once a second. */
  'hud-time': HudTime
  /** The weapons menu: closed, or open with its weapons (on change). */
  'weapons-menu': WeaponsMenuState
  /** The rest of what is drawn over the world (hud/WorldOverlay.vue), on change; null out of game. */
  overlay: Overlay | null
  /** The characters, in the order of the per-frame data (hud/frame.ts). */
  labels: LabelInfo[]
  /** The replay toolbar (hud/ReplayBar.vue), on change; null out of replays. */
  replay: ReplayState | null
  /** A question of the engine (gui/question.cpp): it waits for `answer`. */
  question: { text: string; warning: boolean }
  /** After `save-replay`. */
  'replay-saved': { status: 'saved' | 'failed' | 'invalid'; name: string }
  /** The pointer over the world (Mouse): a cursors.xml name, '' standard, 'none' hidden. */
  pointer: { name: string }
  /** After `snapshot` (handled here: Engine.snapshot). */
  snapshot: { file: string | null } & SnapshotView
}
/** A debug snapshot's moment (web/bridge.cpp SaveSnapshot): its map, game time (ms), the view's centre (world pixels) and zoom. */
export interface SnapshotView { map: string; time: number; x: number; y: number; zoom: number }
/** Interface::DrawReplayInfo: `toolbar` shown (else the normal bar), paused,
 *  speed 1-8, `progress` 0-1 of the replay's duration. */
export interface ReplayState { toolbar: boolean; paused: boolean; speed: number; progress: number }
/** web/overlay.cpp: game messages (`time`: when, ms of game time), the
 *  network chat's lines, the map's author (two lines, at the start), the
 *  weapon help, the fps counter, the network wait, whether the minimap
 *  shows, and the water's color. */
export interface Overlay {
  messages: { text: string; color: string; time: number }[]
  chat: { text: string; color: string }[]
  author: [string, string] | null
  help: { id: string; text: string } | null
  fps: string | null; waiting: string | null; minimap: boolean; water: string | null
}
export interface LabelInfo { team: string; name: string; color: string }
export interface HudTeam { id: string; name: string; energy: number; max: number; rank: number; color: string; active: boolean }
/** What the engine's bottom bar shows (web/hud.cpp). `ammo` -1: unlimited. */
export interface Hud {
  shown: boolean; mine: boolean; menu: boolean
  team: string; teamName: string; player: string; character: string; energy: number; maxEnergy: number; dead: boolean
  weapon: string; weaponName: string; ammo: number; wind: number; teams: HudTeam[]
}
/** `turn`: seconds left (null: no turn timer), drained over `total`; `clock`: the game's "m:ss". */
export interface HudTime { turn: number | null; total: number; emergency: boolean; clock: string }
/** category: 1 heavy, 2 rifle, 3 throw, 4 special, 5 duel, 6 move, 7 tool; `wait`: turns before a weapon with no ammo comes. */
export interface MenuWeapon { id: string; name: string; category: number; ammo: number; wait: number | null }
export type WeaponsMenuState = { open: false } | { open: true; current: string; usable: boolean; weapons: MenuWeapon[] }
/** facing: the active character's (-1 left, 1 right); aim: the weapon's firing
 *  angles when it aims (degrees facing right, y down; touch/sling.ts), else null;
 *  fuse: its fuse when the player may set it (seconds, 1 to longest), else null;
 *  flying: what the player steers is under way (a tux in the air, the grapple hooked, the jet pack on);
 *  charge: it charges a strength; jumps: the game mode's (touch/jumps.ts). */
export interface Turn {
  mine: boolean; weapon: string; menu: boolean; bar: [width: number, height: number]; facing: -1 | 1
  aim: [lowest: number, highest: number, current: number] | null; fuse: [seconds: number, longest: number] | null
  flying: boolean; charge: boolean; jumps: Record<JumpAction, Jump>
}
export type EngineEvent = keyof EngineEvents
export type Listener = <K extends EngineEvent>(type: K, data: EngineEvents[K]) => void

export type Command =
  | { type: 'pause' | 'resume' | 'quit' | 'resize' | 'gl-restored' } | { type: 'weapon'; id: string }
  | ({ type: 'save-team'; previous?: string } & CustomTeam) | { type: 'delete-team'; name: string }
  | { type: 'save-mode'; name: string; mode: string; rules: GameSetup['rules'] }
  | { type: 'set-keys'; keys: KeyBinding[] }
  // Touch controls: an action of the key bindings pressed/released (whatever its
  // key), the mouse wheel's weapon setting, the weapons menu, a chat line.
  | { type: 'key'; action: string; pressed: boolean } | { type: 'wheel'; up: boolean }
  | { type: 'weapons-menu' } | { type: 'chat'; text: string }
  // The touch slingshot (touch/sling.ts): face and aim, fire at a strength (0-1); the fuse.
  | { type: 'aim'; angle: number; facing: -1 | 1 } | { type: 'shoot-at'; strength: number } | { type: 'fuse'; seconds: number }
  // A target picked on the map (touch/target.ts), world pixels: as a click there, facing first.
  | { type: 'target'; x: number; y: number; facing?: -1 | 1 }
  // Controller bumpers: the next (1) or previous (-1) weapon the team can use.
  | { type: 'cycle-weapon'; step: 1 | -1 }
  // The HUD: its buttons (a click or a long click on the character, the weapon,
  // the clock), the share of the frame's height it covers, the weapons menu.
  | { type: 'hud-click' | 'hud-long-click'; target: 'character' | 'weapon' | 'clock' } | { type: 'hud-rect'; bottom: number }
  | { type: 'pick-weapon'; id: string } | { type: 'close-weapons-menu' }
  // The minimap: centre the camera on this point (minimap pixels).
  | { type: 'minimap'; x: number; y: number }
  // The view (camera/controller.ts): zoom about frame pixel x, y; a pinch took the touch's press over.
  | { type: 'zoom'; zoom: number; x: number; y: number } | { type: 'cancel-press' }
  // The replay toolbar's buttons (Interface::ReplayClick); `bar` switches to the normal bar and back.
  | { type: 'replay'; action: 'play' | 'stop' | 'skip' | 'skip-long' | 'slower' | 'faster' | 'bar' }
  // The answer to the engine's question (default: its default choice).
  | { type: 'answer'; value?: number }
  // The last game's replay, saved under `name` (results' "Save replay?").
  | { type: 'save-replay'; name: string; comment: string }
  // The network lobby: chat, leave, validate (client) or start (master), one
  // local team more or less, a local team's change (another team, alliance,
  // characters, player name), the master's map and Game tab. A map's pack is mounted.
  | { type: 'lobby-chat'; text: string } | { type: 'lobby-leave' | 'lobby-ready' } | { type: 'lobby-teams'; count: number }
  | { type: 'lobby-team'; team: string; id?: string; group?: number; characters?: number; player?: string }
  | { type: 'lobby-map'; id: string } | { type: 'lobby-rules'; mode: string; rules: GameSetup['rules']; room?: RoomOptions } | { type: 'map-ready'; id: string }
  // A vote to kick a player out (any time online): start one, vote, or (the host) tell its result.
  | { type: 'vote'; kind: Ballot['kind']; target: number }
  | { type: 'join'; count: number }
  // Our own choice: the AI plays for us while we are away from a network game (unless the room's `ai` decides).
  | { type: 'stand-in'; on: boolean }
  // Debug snapshots (Engine.snapshot, seek): the game so far; a replay to a game time, paused; the view.
  | { type: 'restart' } | { type: 'snapshot' } | { type: 'seek'; time: number } | { type: 'view'; x: number; y: number; zoom: number }

// Menus read the same data from the build-time catalog.json (scripts/gen-catalog.mjs),
// so they never wait for the engine; wx_catalog stays available for diagnostics.
export interface Engine {
  readonly mock: boolean
  setConfig(config: Config): void | Promise<void>
  startGame(setup: GameSetup): void | Promise<void>
  command(cmd: Command): void
  /** Our player did something: the relay counts it as the room's activity. */
  active(): void
  catalog(): LiveCatalog
  /** A game mode (built-in or saved) as its file sets it; null during a game. */
  gameMode(mode: string): ModeConfig | null
  /** The saved replays, newest first. */
  replays(): ReplayFile[]
  /** Mounts a map's pack (a network game's map, chosen by its master). */
  mountMap(map: string): Promise<void>
  /** The game so far as a replay file, its moment and the "Quality" level drawing it (null when not recorded: a replay watched). */
  snapshot(): Promise<(SnapshotView & { replay: Uint8Array; quality: Config['graphics'] | null }) | null>
  /** Resolves once the next frame is drawn, before the browser shows it (its canvases can be read). */
  frame(): Promise<void>
  /** A snapshot's replay runs to its time, paused there, and shows its view: the game time shown (ms). */
  seek(view: SnapshotView): Promise<number>
  /** Settled once the map's 3D parts are made (render/layer3d: its scene script's physics too), at once without. */
  ready3d?(): Promise<void>
}

/** Where a debug snapshot's replay is written and read (web/bridge.cpp SNAPSHOT). */
const SNAPSHOT_FILE = '/tmp/snapshot.wrf'

/** Device pixels under which a canvas size is a page going away, not a screen. */
const MIN_PIXELS = 64

const wantMock = () => new URLSearchParams(location.search).has('mock')

/** Loads the wasm engine or, only when asked (?mock) or in development without
 *  an engine build (UI work), the mock; in a deployed build failures show as they are. */
export async function loadEngine(canvas: HTMLCanvasElement, emit: Listener): Promise<Engine> {
  const manifest = wantMock() ? null : await getManifest()
  if (manifest) return loadWasm(canvas, emit, manifest)
  if (!wantMock() && !import.meta.env.DEV) throw new Error('The game engine is missing from this site (packs.json).')
  console.info('[warmux] using the mock engine')
  const { createMockEngine } = await import('./mock')
  return createMockEngine(canvas, emit)
}

// The map a game will use, drawn ahead for 'random' so its pack can load while
// the player is still in the menus; startGame clears it for the next game.
let drawn = ''
/** Maps the random map does not draw (those with 3D parts, where they are not drawn): the session's. */
export const randomMaps = { avoid: (_id: string) => false }
export async function resolveMap(map: string): Promise<string> {
  if (map !== 'random') return map
  const maps = (await getManifest())?.packs.filter((p) => p.map && !randomMaps.avoid(p.map)).map((p) => p.map!) ?? []
  return (drawn ||= maps[Math.floor(Math.random() * maps.length)] ?? 'random')
}

/** The files a game on `map` waits for, with their sizes (for loader.watch). */
export async function gameFiles(map: string): Promise<[string, number][]> {
  const m = await getManifest()
  if (!m) return []
  const id = await resolveMap(map)
  return [['warmux.wasm', m.wasm.size], ...m.packs.filter((p) => p.name === 'core' || p.name === `map-${id}`)
    .map((p): [string, number] => [`${p.name}.data`, p.size])]
}

/** Starts downloading what a game on `map` needs while the player is in the menus. */
export async function prefetchMap(map: string) {
  for (const [file, size] of await gameFiles(map)) download(file, size).catch(() => {}) // startGame reports failures
}

// Engine build output (scripts/build-web.sh): warmux.js exports createWarmux;
// data comes in packs listed in packs.json, each pack <name>.js exporting
// load(Module), which takes its <name>.data from getPreloadedPackage (our
// byte-counted download). `core` is mounted before callMain, a map's pack
// before the game that uses it, music once a game runs.
async function loadWasm(canvas: HTMLCanvasElement, emit: Listener, manifest: Manifest): Promise<Engine> {
  const { packs } = manifest
  // "Quality" (render/quality.ts) and "Remastered": Low divides the canvas'
  // backing store by the frame's whole zoom (economy; the browser scales it
  // up); above, the GPU draws the world with the remastered art (render/index.ts,
  // loaded when first used), with 4× MSAA at High. Not remastered, the
  // original draws it, in software. Auto steps down on the frame times of gameplay.
  // The Toaster Oven is Low with a frame of a quarter of the pixels, the Abacus draws none (Module.toaster).
  let economy = 1, frameSize = [0, 0], last = 0
  let policy: Quality | null = null, remastered = true
  let gpu: { msaa: boolean; detach: Promise<() => void> } | null = null
  const tick = (d: Float32Array) => {
    const now = performance.now()
    frameSize = [d[F.width] / d[F.base], d[F.height] / d[F.base]] // (as it would be at Low)
    const next = page.hidden ? null : policy?.frame(now - last) // (a hidden page's frames are its timers', not its renderer's)
    last = now
    if (next != null) apply(next)
    else if (policy?.level === 0 && economy === 1) apply(0) // the frame's size is known now
  }
  // Who waits for the next frame drawn (Engine.frame), and for the engine's `snapshot` event.
  const framed: (() => void)[] = [], snapshotTaken: ((s: EngineEvents['snapshot']) => void)[] = []
  const frame = () => new Promise<void>((resolve) => framed.push(resolve))
  let resolveReady!: () => void
  const ready = new Promise<void>((resolve) => (resolveReady = resolve))
  const preloaded = new Map<string, ArrayBuffer>()
  // Everything in parallel: the core data downloads while the engine streams in and compiles.
  for (const p of packs.filter((p) => p.name === 'core')) download(`${p.name}.data`, p.size).catch(() => {}) // mount reports failures
  const { default: createWarmux } = await import(/* @vite-ignore */ engineUrl('warmux.js'))
  let failed!: (err: unknown) => void
  const failure = new Promise<never>((_, reject) => (failed = reject))
  const module = await Promise.race([failure, createWarmux({
    canvas,
    instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
      instantiate('warmux.wasm', manifest.wasm.size, imports).then((r) => done(r.instance, r.module), failed)
      return {} // exports arrive through `done`
    },
    locateFile: (path: string) => engineUrl(path),
    getPreloadedPackage: (url: string) => preloaded.get(url.slice(url.lastIndexOf('/') + 1)),
    // The page draws what moves over the world from these (hud/frame.ts).
    onFrame: (d: Float32Array) => { tick(d); sink.frame(d); framed.splice(0).forEach((f) => f()) },
    onMinimap: sink.minimap,
    onText: textSink, // the world as text (Abacus)
    seatDigest,
    onEngineEvent(type: EngineEvent, json?: string) {
      if (type === 'ready') resolveReady()
      if (type === 'need-music') return fetchTrack(JSON.parse(json!).file)
      if (type === 'snapshot') return snapshotTaken.splice(0).forEach((f) => f(JSON.parse(json!)))
      emit(type, json ? JSON.parse(json) : undefined)
    },
  })])

  // The canvas' size in device pixels, exactly (web/bridge.cpp FitVideoToCanvas
  // makes its backing store that size, so nothing is scaled by the browser).
  // Not while the page is away: a phone may shrink it to almost nothing then
  // (the engine would lay itself out for that); the size it has on return counts.
  // The engine lays itself out again once the size settles (a rotation).
  let device = [0, 0], seen = [0, 0], resized = () => {}
  const fit = () => { if (device[0] && device[1]) module.canvasPixels = device.map((v) => Math.floor(v / economy)) }
  const take = () => {
    if (page.hidden || Math.min(seen[0], seen[1]) < MIN_PIXELS || `${seen}` === `${device}`) return false
    device = seen
    fit()
    return true
  }
  const pixels = new ResizeObserver(([e]) => {
    const box = e.devicePixelContentBoxSize?.[0]
    const css = [e.contentRect.width * devicePixelRatio, e.contentRect.height * devicePixelRatio]
    // Exact device pixels where reported (and plausible: emulated ratios report CSS pixels).
    seen = box && Math.abs(box.inlineSize - css[0]) <= 1 ? [box.inlineSize, box.blockSize] : css.map(Math.round)
    if (take()) resized()
  })
  try { pixels.observe(canvas, { box: 'device-pixel-content-box' }) } catch { pixels.observe(canvas) } // Safari: CSS pixels × devicePixelRatio

  // One mount per pack, shared by every caller.
  const mounted = new Map<string, Promise<void>>()
  const mount = (name: string): Promise<void> => {
    const pack = packs.find((p) => p.name === name)
    if (!pack) return Promise.resolve()
    if (!mounted.has(name)) mounted.set(name, (async () => {
      const [{ default: load }, data] = await Promise.all([
        import(/* @vite-ignore */ engineUrl(`${name}.js`)),
        download(`${name}.data`, pack.size),
      ])
      preloaded.set(`${name}.data`, data)
      if (name === 'core') emit('stage', { name: 'unpack' })
      await load(module)
      preloaded.delete(`${name}.data`) // its files now live in the engine's file system
      if (pack.map) send('wx_command', { type: 'map-ready', id: pack.map }) // a network game may wait for it
    })())
    return mounted.get(name)!
  }

  await mount('core')
  emit('stage', { name: 'start' })
  module.callMain([])
  await ready
  const call = (name: string, arg: unknown) => module.ccall(name, 'string', ['string'], [typeof arg === 'string' ? arg : JSON.stringify(arg)])
  // Commands wait, in order, until the engine is at a safe point (Module.safe,
  // web/bridge.cpp): mid-load, a call would run inside its half-done work.
  const queue: [string, unknown][] = []
  const drain = () => {
    if (!module.safe) return void setTimeout(drain, 16)
    for (let c; (c = queue.shift()); ) call(...c)
  }
  const send = (name: string, arg: unknown) => { queue.push([name, arg]); if (queue.length === 1) drain() }
  let resizing = 0
  resized = () => { clearTimeout(resizing); resizing = setTimeout(() => send('wx_command', { type: 'resize' }), 250) }
  // Away, the engine's sound (SDL's audio context) is suspended: nothing
  // plays from a hidden page. Back, it goes on, and the canvas takes its size again.
  let suspended = false
  onLifecycle({
    hide() {
      const audio: AudioContext | undefined = module.SDL2?.audioContext
      if (audio?.state === 'running') { suspended = true; audio.suspend() }
    },
    show() {
      last = performance.now() // (the time away: no frame)
      if (suspended) module.SDL2?.audioContext?.resume()
      suspended = false
      if (take()) resized()
    },
  })
  // A lost WebGL context of the engine's canvas (phones drop them in the
  // background) comes back if the loss is prevented; then SDL's renderer starts afresh.
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault())
  canvas.addEventListener('webglcontextrestored', () => send('wx_command', { type: 'gl-restored' }))
  const top: Level = typeof WebGL2RenderingContext === 'undefined' ? 1 : 2
  let caps = ''
  const report = (c: RendererCaps) => { if (JSON.stringify(c) !== caps) emit('renderer', c); caps = JSON.stringify(c) }
  const apply = (level: Level) => {
    const zoom = level === 0 && frameSize[0] ? Math.max(1, Math.floor(Math.min(device[0] / frameSize[0], device[1] / frameSize[1])) || 1) : 1 // (no frame yet: tick applies it)
    if (zoom !== economy) {
      economy = zoom
      fit()
      send('wx_command', { type: 'resize' })
    }
    const msaa = remastered && level > 0 ? level === 2 : null // the GPU's, else software
    if (gpu && gpu.msaa !== msaa) {
      gpu.detach.then((detach) => detach(), () => {})
      gpu = null
    }
    if (msaa === null) return report(NO_CAPS)
    if (gpu) return
    const attached = (gpu = { msaa, detach: import('../render').then((r) =>
      r.attachWorldRenderer(module, { antialias: msaa, art: new URL('hd/world/', document.baseURI) })) })
    attached.detach.then((r) => gpu === attached && report(capsOf(r)), (err) => {
      console.warn('[warmux] no GPU renderer:', err)
      if (gpu !== attached) return
      gpu = null
      if (policy) policy.level = 0
      apply(0)
    })
  }
  const refresh = refreshRate()
  let setting = ''
  const setQuality = async (graphics: Config['graphics'], art: boolean) => {
    if (`${graphics} ${art}` === setting) return
    setting = `${graphics} ${art}`
    remastered = art
    if (module.toaster !== thrift(graphics)) { // at once: a game may start (and size its frame) before the rate is known
      module.toaster = thrift(graphics)
      send('wx_command', { type: 'resize' })
    }
    const conditions = `${screen.width}x${screen.height}@${devicePixelRatio} ${await refresh}Hz ${manifest.version}${art ? ' remastered' : ''}`
    // not remastered, Medium and High are the same: the original
    policy = quality(graphics === 'auto' ? AUTO : thrift(graphics) ? 0 : ((LEVELS as readonly string[]).indexOf(graphics) as Level), localStorage, conditions, await refresh, art ? top : Math.min(top, 1) as Level)
    apply(policy.level)
  }
  // Music: one pack per track, fetched when the engine is to play it.
  const fetchTrack = (file: string) => {
    const pack = packs.find((p) => p.music === file)
    if (pack) mount(pack.name).then(() => send('wx_command', { type: 'music-loaded', file }), (err) => console.warn('[warmux] music unavailable:', err))
  }

  return {
    mock: false,
    async setConfig(config) {
      // The language's catalog, and the CJK font the engine picks for ja/zh
      // (default_language_fonts in warmux_default_config.xml), before the engine switches.
      await Promise.all([`locale-${config.language}`, ...(/^(ja|zh)_/.test(config.language) ? ['font-cjk'] : [])].map(mount))
      const { graphics, remastered, ...engineConfig } = config
      send('wx_set_config', thrift(graphics) ? { ...engineConfig, ...TOASTER_CONFIG } : engineConfig)
      void setQuality(graphics, remastered) // once the display's refresh rate is known
    },
    async startGame(setup) {
      const watch = setup.replay || setup.snapshot
      const map = watch ? setup.map : await resolveMap(setup.map)
      if (!watch) drawn = ''
      module.netTakeover = setup.network?.takeover ? setup.network.room : '' // (web_socket.js)
      await mount(`map-${map}`)
      if (setup.snapshot) module.FS.writeFile(SNAPSHOT_FILE, Uint8Array.from(atob(setup.snapshot), (c) => c.charCodeAt(0)))
      send('wx_start_game', setup.snapshot ? { snapshot: true } : setup.replay ? { replay: setup.replay } : { ...setup, map })
    },
    command: (cmd) => send('wx_command', cmd),
    active: () => module.netActive?.(),
    ready3d: () => (module as { layer3dReady?: () => Promise<void> }).layer3dReady?.() ?? Promise.resolve(),
    catalog: () => JSON.parse(call('wx_catalog', '')),
    gameMode: (mode) => JSON.parse(call('wx_game_mode', mode)),
    replays: () => JSON.parse(call('wx_replays', '')),
    mountMap: (map) => mount(`map-${map}`),
    async snapshot() {
      const taken = new Promise<EngineEvents['snapshot']>((resolve) => snapshotTaken.push(resolve))
      send('wx_command', { type: 'snapshot' })
      const { file, ...view } = await taken
      return file ? { ...view, replay: module.FS.readFile(file) as Uint8Array, quality: module.toaster ? [TOASTER, ABACUS][module.toaster - 1] as Config['graphics'] : policy ? LEVELS[policy.level] : null } : null
    },
    frame,
    async seek(view) {
      // The engine runs the replay's steps at once (Game::RequestTime), drawing
      // once a second meanwhile; the frame at its time ends it. A replay that
      // stops short (it ended) gets there no more: shown as it is.
      send('wx_command', { type: 'seek', time: view.time })
      await frame() // (Module.gameTime was the last game's until then)
      for (let shown = -1, since = performance.now(); (module.gameTime ?? 0) < view.time - 20 && performance.now() - since < 5000;) {
        if (module.gameTime !== shown) [shown, since] = [module.gameTime, performance.now()]
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      send('wx_command', { type: 'view', x: view.x, y: view.y, zoom: view.zoom })
      await frame()
      await frame()
      return module.gameTime
    },
  }
}
