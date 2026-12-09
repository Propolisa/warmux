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
export interface GameSetup { map: string; mode: string; rules?: GameRules; teams: TeamSetup[]; network?: NetworkSetup }

export interface Config {
  music: number; effects: number; language: string; quality: 'low' | 'medium' | 'high'; touch: boolean
  energy: boolean; names: boolean; wind: number
}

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
  progress: { label: string; loaded: number; total: number }
}
export type EngineEvent = keyof EngineEvents
export type Listener = <K extends EngineEvent>(type: K, data: EngineEvents[K]) => void

export type Command = { type: 'pause' | 'resume' | 'quit' } | { type: 'weapon'; id: string }

// Menus read the same data from the build-time catalog.json (scripts/gen-catalog.mjs),
// so they never wait for the engine; wx_catalog stays available for diagnostics.
export interface Engine {
  readonly mock: boolean
  setConfig(config: Config): void
  startGame(setup: GameSetup): void
  command(cmd: Command): void
}

const ENGINE_URL = 'engine/warmux.js'
const wantMock = () => new URLSearchParams(location.search).has('mock')

/** Loads the wasm engine (lazily, on first game) or falls back to the mock. */
export async function loadEngine(canvas: HTMLCanvasElement, emit: Listener): Promise<Engine> {
  if (!wantMock()) {
    try {
      return await loadWasm(canvas, emit)
    } catch (err) {
      console.info('[warmux] wasm engine unavailable, using mock:', err)
    }
  }
  const { createMockEngine } = await import('./mock')
  return createMockEngine(canvas, emit)
}

async function loadWasm(canvas: HTMLCanvasElement, emit: Listener): Promise<Engine> {
  const url = new URL(ENGINE_URL, document.baseURI).href
  const head = await fetch(url, { method: 'HEAD' })
  if (!head.ok || !head.headers.get('content-type')?.includes('javascript')) throw new Error(`${url}: ${head.status}`)
  const { default: createWarmux } = await import(/* @vite-ignore */ url)

  let resolveReady!: () => void
  const ready = new Promise<void>((r) => (resolveReady = r))
  const module = await createWarmux({
    canvas,
    locateFile: (path: string) => new URL(`engine/${path}`, document.baseURI).href,
    // Emscripten's standard status line: "Downloading data... (123/456)".
    setStatus(text: string) {
      const m = text.match(/^(.*?)\s*\((\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)\)/)
      if (m) emit('progress', { label: m[1], loaded: +m[2], total: +m[3] })
    },
    onEngineEvent(type: EngineEvent, json?: string) {
      const data = json ? JSON.parse(json) : undefined
      if (type === 'ready') resolveReady()
      emit(type, data)
    },
  })
  await ready
  const call = (name: string, arg?: unknown) =>
    module.ccall(name, 'string', arg === undefined ? [] : ['string'], arg === undefined ? [] : [JSON.stringify(arg)])

  return {
    mock: false,
    setConfig: (config) => call('wx_set_config', config),
    startGame: (setup) => call('wx_start_game', setup),
    command: (cmd) => call('wx_command', cmd),
  }
}
