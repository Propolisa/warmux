// JS side of the engine contract (docs/ARCHITECTURE.md, "JS ↔ engine bridge").
// The wasm module exports wx_catalog / wx_set_config / wx_start_game /
// wx_command (JSON strings in and out) and reports back through
// Module.onEngineEvent(type, json). The mock engine implements the same
// Engine interface so every screen works without the wasm build.

export interface Team { id: string; name: string; characters: string[]; flag: string | null }
export interface MapInfo {
  id: string; name: string; preview: string | null
  author: { name: string | null; nickname: string | null; country: string | null }
  water: string | null; mines: number
}
export interface GameMode extends GameRules { id: string; maxTeams: number; nbCharacters: number }
export interface KeyBinding { key: string; action: string; shift?: true; control?: true; alt?: true }
export interface Catalog {
  version: string
  art: Record<string, string>
  teams: Team[]; maps: MapInfo[]; gameModes: GameMode[]; keyBindings: KeyBinding[]
  weaponIcons: Record<string, string> // weapon id -> engine/data path
  languages: { code: string; name: string }[]
  credits: { title: string; sections: { title: string; people: { name: string; nickname: string | null; description: string | null; country: string | null }[] }[] }[]
}

export type PlayerKind = 'human' | 'ai' | 'ai_dumb' | 'ai_strong'
export interface TeamSetup { id: string; player: PlayerKind; characters: number; name: string; group: number }
export interface NetworkSetup { relay: string; role: 'host' | 'join'; room: string; password?: string }
/** Game mode editor values (game_mode_editor.cpp), overriding the mode's file. */
export interface GameRules {
  rules: string; turnDuration: number; characterSwitching: string; initialEnergy: number
  maxEnergy: number; deathModeDelay: number; deathModeDamage: number; gravity: number
}
/** Weapon settings of the Game tab (WeaponCfgBox): ammo and setting values by weapon id. */
export type WeaponRules = Record<string, Record<string, number>>
export interface GameSetup {
  map: string; mode: string; rules?: GameRules & { weapons?: WeaponRules }; teams: TeamSetup[]; network?: NetworkSetup
}

/** Options menu values (options_menu.cpp); `resolution` is the internal height (0: auto). */
export interface Config {
  music: number; effects: number; musicOn: boolean; effectsOn: boolean; frequency: number; warnNewPlayer: boolean
  language: string; quality: 'low' | 'medium' | 'high'; resolution: number; maxFps: number
  wind: number; multisky: boolean; energy: boolean; names: boolean
  lefthanded: boolean; scrollOnBorder: boolean; scrollBorderSize: number
}

/** Teams editor entry (team/custom_team.cpp): head commander and 10 character names. */
export interface CustomTeam { name: string; characters: string[] }
/** Engine-side data (wx_catalog): what the player created, as opposed to the static catalog. */
export interface LiveCatalog { gameModes: string[]; customTeams: CustomTeam[] }
export interface WeaponSetting { name: string; value: number; min: number; bool: boolean }
export interface WeaponConfig { id: string; name: string; ammo: number; settings: WeaponSetting[] }
export interface ModeConfig extends GameRules { weapons: WeaponConfig[] }

export interface TeamResult { id: string; name: string; energy: number; alive: boolean }
export interface Results { winner: string | null; teams: TeamResult[] }

/** Engine → UI events. `progress` comes from the module loader (pack downloads). */
export interface EngineEvents {
  ready: void
  'game-started': void
  'game-over': Results
  quit: void
  error: { message: string }
  net: { state: string; message?: string }
  /** The game waits in an in-game menu until `resume` or `quit`. */
  menu: { name: 'pause' | 'help' | 'options' }
  progress: { label: string; loaded: number; total: number }
}
export type EngineEvent = keyof EngineEvents
export type Listener = <K extends EngineEvent>(type: K, data: EngineEvents[K]) => void

export type Command =
  | { type: 'pause' | 'resume' | 'quit' } | { type: 'weapon'; id: string }
  | ({ type: 'save-team'; previous?: string } & CustomTeam) | { type: 'delete-team'; name: string }
  | { type: 'save-mode'; name: string; mode: string; rules: GameSetup['rules'] }

// Menus read the same data from the build-time catalog.json (scripts/gen-catalog.mjs),
// so they never wait for the engine; wx_catalog stays available for diagnostics.
export interface Engine {
  readonly mock: boolean
  setConfig(config: Config): void | Promise<void>
  startGame(setup: GameSetup): void | Promise<void>
  command(cmd: Command): void
  catalog(): LiveCatalog
  /** A game mode (built-in or saved) as its file sets it; null during a game. */
  gameMode(mode: string): ModeConfig | null
}

const wantMock = () => new URLSearchParams(location.search).has('mock')
const engineUrl = (file: string) => new URL(`engine/${file}`, document.baseURI).href

/** Loads the wasm engine (lazily, on first game) or falls back to the mock. */
// The mock stands in only when asked (?mock) or, in development, when no engine
// was built (UI work); in a deployed build any failure is shown as it is.
export async function loadEngine(canvas: HTMLCanvasElement, emit: Listener): Promise<Engine> {
  if (!wantMock()) {
    const res = await fetch(engineUrl('packs.json'))
    if (res.ok) return loadWasm(canvas, emit, (await res.json()).packs)
    if (!import.meta.env.DEV) throw new Error(`The game engine is missing from this site (packs.json: ${res.status}).`)
  }
  console.info('[warmux] using the mock engine')
  const { createMockEngine } = await import('./mock')
  return createMockEngine(canvas, emit)
}

// Engine build output (scripts/, see status of the WASM build): warmux.js
// exports createWarmux; data comes in packs listed in packs.json, each pack
// <name>.js exporting load(Module). `core` (+ `music`) must be mounted before
// callMain; a map's pack only before the game that uses it.
interface Pack { name: string; map?: string; size: number }

async function loadWasm(canvas: HTMLCanvasElement, emit: Listener, packs: Pack[]): Promise<Engine> {
  const { default: createWarmux } = await import(/* @vite-ignore */ engineUrl('warmux.js'))

  let resolveReady!: () => void
  const ready = new Promise<void>((r) => (resolveReady = r))
  const module = await createWarmux({
    canvas,
    locateFile: (path: string) => engineUrl(path),
    onEngineEvent(type: EngineEvent, json?: string) {
      if (type === 'ready') resolveReady()
      emit(type, json ? JSON.parse(json) : undefined)
    },
  })

  const mounted = new Set<string>()
  async function mount(names: string[], progress: Listener = emit) {
    const todo = packs.filter((p) => names.includes(p.name) && !mounted.has(p.name))
    const total = todo.reduce((n, p) => n + p.size, 0)
    let loaded = 0
    for (const p of todo) {
      progress('progress', { label: p.map ? 'Maps' : 'Data', loaded, total })
      const { default: load } = await import(/* @vite-ignore */ engineUrl(`${p.name}.js`))
      await load(module)
      mounted.add(p.name)
      loaded += p.size
    }
    progress('progress', { label: '', loaded: total, total })
  }

  await mount(['core'])
  module.callMain([])
  await ready
  const call = (name: string, arg: unknown) => module.ccall(name, 'string', ['string'], [typeof arg === 'string' ? arg : JSON.stringify(arg)])
  // Music is the largest pack and optional: it streams in after start, quietly,
  // and the engine starts the playlist it was asked for once it lands.
  mount(['music'], () => {}).then(() => call('wx_command', { type: 'music-loaded' }), (err) => console.warn('[warmux] music unavailable:', err))

  return {
    mock: false,
    async setConfig(config) {
      // The language's catalog, and the CJK font the engine picks for ja/zh
      // (default_language_fonts in warmux_default_config.xml), before the engine switches.
      await mount([`locale-${config.language}`, ...(/^(ja|zh)_/.test(config.language) ? ['font-cjk'] : [])], () => {})
      call('wx_set_config', config)
    },
    async startGame(setup) {
      const maps = packs.filter((p) => p.map).map((p) => p.map!)
      const map = setup.map === 'random' ? maps[Math.floor(Math.random() * maps.length)] : setup.map
      await mount([`map-${map}`])
      call('wx_start_game', { ...setup, map })
    },
    command: (cmd) => call('wx_command', cmd),
    catalog: () => JSON.parse(call('wx_catalog', '')),
    gameMode: (mode) => JSON.parse(call('wx_game_mode', mode)),
  }
}
