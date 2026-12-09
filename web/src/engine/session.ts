// One engine per page (a wasm module can't be torn down). It starts in the
// background as soon as a menu needs engine-side data (custom teams, weapon
// settings), so games also start faster. Exposes the game's lifecycle as
// reactive state for overlays.
import { reactive, watch } from 'vue'
import { loadEngine, type Command, type Engine, type EngineEvent, type EngineEvents, type GameSetup, type LiveCatalog, type Results, type WeaponConfig } from './bridge'
import { go, settings, view } from '../store'

type Phase = 'loading' | 'playing' | 'paused' | 'results' | 'error'

export const game = reactive({
  phase: 'loading' as Phase,
  /** In-game menu the engine waits in (while paused). */
  menu: 'pause' as EngineEvents['menu']['name'],
  progress: { label: '', loaded: 0, total: 0 },
  results: null as Results | null,
  error: '',
  mock: false,
})

/** Engine-side catalog; filled once the engine runs (see useEngine). */
export const live = reactive<LiveCatalog & { ready: boolean }>({ ready: false, gameModes: [], customTeams: [] })

let engine: Promise<Engine> | null = null

function onEvent<K extends EngineEvent>(type: K, data: EngineEvents[K]) {
  const d = data as never
  switch (type) {
    case 'progress': game.progress = d; break
    case 'game-started': game.phase = 'playing'; break
    case 'menu': game.menu = (d as EngineEvents['menu']).name; game.phase = 'paused'; break
    case 'game-over': game.results = d; game.phase = 'results'; break
    case 'quit': if (view.value === 'game') go('main'); break
    case 'error': game.error = (d as EngineEvents['error']).message; game.phase = 'error'; break
  }
}

const config = () => ({ ...settings })

export function useEngine(): Promise<Engine> {
  engine ??= loadEngine(document.getElementById('canvas') as HTMLCanvasElement, onEvent).then((e) => {
    game.mock = e.mock
    e.setConfig(config())
    Object.assign(live, e.catalog(), { ready: true })
    return e
  })
  engine.catch(() => (engine = null))
  return engine
}

export async function startGame(setup: GameSetup) {
  Object.assign(game, { phase: 'loading', results: null, error: '', progress: { label: 'Loading engine', loaded: 0, total: 0 } })
  try {
    await (await useEngine()).startGame(JSON.parse(JSON.stringify(setup)))
  } catch (err) {
    onEvent('error', { message: String(err) })
  }
}

export async function command(cmd: Command) {
  if (cmd.type === 'resume') game.phase = 'playing'
  const e = await engine
  e?.command(cmd)
  if (e && (cmd.type === 'save-team' || cmd.type === 'delete-team')) live.customTeams = e.catalog().customTeams
}

const weapons = new Map<string, WeaponConfig[]>()
/** Weapon settings of a game mode as its file sets them (cached: loading a mode is not free). */
export async function weaponsOf(mode: string): Promise<WeaponConfig[]> {
  if (!weapons.has(mode)) weapons.set(mode, (await useEngine()).weapons(mode))
  return weapons.get(mode)!
}

watch(settings, async () => (await engine)?.setConfig(config()), { deep: true })
