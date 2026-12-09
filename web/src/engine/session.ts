// One engine per page (a wasm module can't be torn down), driven by the
// Game view. Exposes the game's lifecycle as reactive state for overlays.
import { reactive, watch } from 'vue'
import { loadEngine, type Command, type Engine, type EngineEvent, type EngineEvents, type GameSetup, type Results } from './bridge'
import { go, settings, view } from '../store'

type Phase = 'loading' | 'playing' | 'paused' | 'results' | 'error'

export const game = reactive({
  phase: 'loading' as Phase,
  progress: { label: '', loaded: 0, total: 0 },
  results: null as Results | null,
  error: '',
  mock: false,
})

let engine: Promise<Engine> | null = null

function onEvent<K extends EngineEvent>(type: K, data: EngineEvents[K]) {
  const d = data as never
  switch (type) {
    case 'progress': game.progress = d; break
    case 'game-started': game.phase = 'playing'; break
    case 'game-over': game.results = d; game.phase = 'results'; break
    case 'quit': if (view.value === 'game') go('main'); break
    case 'error': game.error = (d as EngineEvents['error']).message; game.phase = 'error'; break
  }
}

const config = () => ({ ...settings })

export async function startGame(canvas: HTMLCanvasElement, setup: GameSetup) {
  Object.assign(game, { phase: 'loading', results: null, error: '', progress: { label: 'Loading engine', loaded: 0, total: 0 } })
  try {
    engine ??= loadEngine(canvas, onEvent)
    const e = await engine
    game.mock = e.mock
    e.setConfig(config())
    await e.startGame(JSON.parse(JSON.stringify(setup)))
  } catch (err) {
    engine = null
    onEvent('error', { message: String(err) })
  }
}

export async function command(cmd: Command) {
  if (cmd.type === 'pause') game.phase = 'paused'
  if (cmd.type === 'resume') game.phase = 'playing'
  ;(await engine)?.command(cmd)
}

watch(settings, async () => (await engine)?.setConfig(config()), { deep: true })
