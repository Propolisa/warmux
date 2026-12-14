// One engine per page (a wasm module can't be torn down). It starts in the
// background as soon as a menu needs engine-side data (custom teams, weapon
// settings), so games also start faster. Exposes the game's lifecycle as
// reactive state for overlays.
import { computed, reactive, watch } from 'vue'
import { gameFiles, loadEngine, prefetchMap, randomMaps, type Away, type Command, type Engine, type EngineEvent, type EngineEvents, type GameSetup, type LiveCatalog, type Lobby, type LobbyPlayer, type ModeConfig, type ReplayFile, type Results, type Turn } from './bridge'
import { onBallot } from './vote'
import { watch as watchDownloads } from './loader'
import { art, catalog, go, network, renderer, settings, supports3d, view } from '../store'
import { language, t } from '../i18n'
import { hud, resetHud } from '../hud/hud'
import { applyPointer, pointerCss } from '../hud/pointer'
import { page } from '../lifecycle'

type Phase = 'loading' | 'lobby' | 'playing' | 'paused' | 'results' | 'error'

export const game = reactive({
  phase: 'loading' as Phase,
  /** In-game menu the engine waits in (while paused). */
  menu: 'pause' as EngineEvents['menu']['name'],
  /** value: 0..1 of everything the game start waits for; stalled: a download is being retried. */
  progress: { label: '', value: 0, stalled: false },
  results: null as Results | null,
  error: '',
  mock: false,
  /** Whose turn it is (touch controls), null when unknown. */
  turn: null as Turn | null,
  /** Total energy of the local players' teams (-1 out of game), to feel hits. */
  energy: -1,
  /** The engine's question it waits on (gui/question.cpp), until answered. */
  question: null as EngineEvents['question'] | null,
  /** A saved replay is being watched (its end leads back to the replays). */
  watching: false,
  /** The outcome of the last save-replay. */
  replaySaved: null as EngineEvents['replay-saved'] | null,
  /** A network game: the engine's lobby while it runs (null otherwise), and
   *  whether the connection is up (connecting: until `net` connected). */
  network: false,
  lobby: null as Lobby | null,
  net: 'none' as 'none' | 'connecting' | 'connected' | 'closed',
  /** The player chose to leave the network game (its end is no news). */
  leaving: false,
  /** Players who left the network game (`at`: when, ms), for a notice. */
  left: [] as { name: string; at: number }[],
  /** The match's players as they leave and come back (the engine's report), null until one. */
  roster: null as LobbyPlayer[] | null,
  /** How many teams we may join the running match with (0: we may not: network/join.h). */
  joinMax: 0,
  /** What ended the network game, shown wherever the player is (App.vue). */
  netMessage: '',
  /** The host left the network game (`from`, its name; `at`: when, ms) and
   *  the room went on, hosted by us (`heir`) or another player, until the next game. */
  migration: null as { from: string; heir: boolean; at: number } | null,
  /** The host's name while its link is silent (it dropped: it may come back), else ''. */
  hostAway: '',
  /** Who is away from the match (`at`: when we heard, ms), null when nobody. */
  away: null as (Away & { at: number }) | null,
  /** We host a match we started alone, and it waits for a friend to join it (network/away.h). */
  alone: false,
  /** Our game went out of sync: we take the match again from the host (when, ms), else 0. */
  resyncing: 0,
  /** The relay told us no one did anything in our room for a while, until someone does
   *  (server/protocol.js, "Activity"): since when, and when a public one may be taken over
   *  or deleted (0: never, it has a password), ms; null otherwise. */
  roomIdle: null as { lastActive: number; abandonAt: number } | null,
})

/** The players of the network game (the lobby's; in a match, those who left aside), and us. */
export const players = computed(() => game.phase === 'lobby' ? game.lobby?.players ?? []
  : game.roster ?? (game.lobby?.players ?? []).filter((p) => !game.left.some((l) => l.name === p.name)))
export const me = computed(() => players.value.find((p) => p.me))
// The host: the lobby's (a match's list drops it as soon as it leaves), else the match's (a joiner has no lobby).
const hostPlayer = () => game.lobby?.players.find((p) => p.master) ?? players.value.find((p) => p.master)

/** Who hosts the network game since its host left ('' if it did not). */
// The game has the keyboard only while a match is played: elsewhere Tab, Enter
// and Space work the page's controls (see engine/src/web/pre.js).
watch(() => view.value === 'game' && game.phase === 'playing',
  (playing) => { document.documentElement.dataset.keys = playing ? 'game' : 'page' }, { immediate: true })

// Away from the page (lifecycle.ts), a local match pauses, as with the pause
// button: the player comes back to its pause menu over the world as it was.
// A network match is everyone's: it goes on without us (the engine says we
// are away, AppWarmux::CheckInactive, and catches up on return), unheard (bridge.ts).
watch(() => page.hidden && view.value === 'game' && game.phase === 'playing' && !game.network,
  (away) => away && command({ type: 'pause' }))

export const hostNotice = computed(() => {
  const m = game.migration
  if (!m) return ''
  if (m.heir) return m.from ? t('%s left; you are now the host', m.from) : t('You are now the host') // (a paused room's)
  const host = game.lobby?.players.find((p) => p.master), from = m.from || t('The host')
  return host ? t('%s left; %s is now the host', from, host.name) : t('%s left; joining the new host...', from)
})

/** Engine-side catalog; filled once the engine runs (see useEngine). */
export const live = reactive<LiveCatalog & { ready: boolean }>({ ready: false, gameModes: [], customTeams: [], keys: [] })

let engine: Promise<Engine> | null = null

// The loading bar. Each phase a game start waits for has a share: downloads
// count real bytes; the others, which report only when they begin and end,
// creep toward their end while they run (never past it), so the bar never
// stands still and never claims work that is not done.
const SHARE = { bytes: 0.55, unpack: 0.05, start: 0.15, prepare: 0.05, steps: 0.2 }
const now = () => performance.now()
const boot = { unpack: 0, start: 0, ready: 0 } // when each began (ms); ready ends `start`
let prepare = 0 // when the engine was handed the game (until its first loading step)
let steps = { at: 0, step: 0, steps: 0, label: '' } // the game's loading step running
let bytes = { frac: 0, label: '', stalled: false }
const creep = (since: number, tau: number) => (since ? 0.9 * (1 - Math.exp(-(now() - since) / tau)) : 0)
const phase = (began: number, ended: number, tau: number) => (ended ? 1 : creep(began, tau))

function refreshProgress() {
  const value = SHARE.bytes * bytes.frac
    + SHARE.unpack * phase(boot.unpack, boot.start || boot.ready, 500)
    + SHARE.start * phase(boot.start, boot.ready, 2000)
    + SHARE.prepare * phase(prepare, steps.at, 1500)
    + SHARE.steps * (steps.steps ? (steps.step - 1 + creep(steps.at, 600)) / steps.steps : 0)
  const label = steps.label || (bytes.frac < 1 ? bytes.label : prepare ? t('Initialisation') : boot.start && !boot.ready ? t('Starting engine') : boot.unpack ? t('Unpacking data') : '')
  game.progress = { value: Math.max(game.progress.value, Math.min(value, 1)), label, stalled: bytes.stalled }
}

// The random map is one this device draws as made.
randomMaps.avoid = (id) => !supports3d.value && !!catalog.value?.maps.find((m) => m.id === id)?.needs3d

/** The map's 3D parts made (their physics too), so that none are made as the game plays: the loading shows till then
 *  (they began as the engine loaded its map: little or no wait), at most 10 s. */
const ready3d = () => Promise.race([useEngine().then((e) => e.ready3d?.()), new Promise((resolve) => setTimeout(resolve, 10_000))]).catch(() => {})

function onEvent<K extends EngineEvent>(type: K, data: EngineEvents[K]) {
  const d = data as never
  switch (type) {
    case 'stage': boot[(d as EngineEvents['stage']).name] = now(); break
    case 'ready': boot.ready = now(); break
    case 'renderer': renderer.value = d; break
    case 'loading':
      if (game.phase === 'lobby') trackLoading(true) // the master started the network game
      steps = { at: now(), ...(d as EngineEvents['loading']) }
      break
    case 'game-started': void ready3d().then(() => { if (game.phase === 'loading') game.phase = 'playing' }); break
    case 'net': onNet(d); break
    case 'lobby':
      if (game.lobby?.map !== (d as Lobby).map && (d as Lobby).map !== 'random') mountMap((d as Lobby).map) // before its master starts
      game.lobby = d
      game.roster = null // the last match's
      // Back from a game, the results stay until their OK (GameView).
      if (game.phase !== 'results' && game.phase !== 'error') game.phase = 'lobby'
      break
    case 'need-map': mountMap((d as EngineEvents['need-map']).id); break
    case 'peer-left': game.left.push({ name: (d as EngineEvents['peer-left']).name, at: Date.now() }); break
    case 'join': game.joinMax = (d as EngineEvents['join']).max; break
    case 'players': game.roster = (d as EngineEvents['players']).players; break
    case 'away':
      game.away = (d as Away).players.length ? { ...(d as Away), at: Date.now() } : null
      game.alone = !!(d as Away).alone
      break
    case 'vote': onVote(d); break
    case 'menu': game.menu = (d as EngineEvents['menu']).name; game.phase = 'paused'; break
    case 'game-over': game.results = d; game.phase = 'results'; break
    case 'quit': if (view.value === 'game') go(game.watching ? 'replay' : game.network ? 'online' : 'main'); break
    case 'turn': game.turn = d; break
    case 'hud': hud.bar = d; break
    case 'hud-time': hud.time = d; break
    case 'weapons-menu': hud.menu = d; break
    case 'overlay': hud.overlay = d; break
    case 'labels': hud.labels = d; break
    case 'replay': hud.replay = d; break
    case 'question': game.question = d; break
    case 'replay-saved': game.replaySaved = d; break
    case 'pointer': applyPointer(pointerCss((d as EngineEvents['pointer']).name, catalog.value?.cursors, art)); break
    case 'energy': game.energy = (d as EngineEvents['energy']).value; break
    case 'error': game.error = (d as EngineEvents['error']).message; game.phase = 'error'; break
  }
}

/** What a player voted out is told. */
export const VOTED_OUT = () => t('You were voted out. No hard feelings!')

// A ballot of a vote to kick (vote.ts). Voted out, we leave as by Quit (GameView), and are told why.
function onVote(b: EngineEvents['vote']) {
  onBallot(b, hostPlayer()?.id ?? -1)
  if (b.kind !== 'kicked' || b.target !== me.value?.id) return
  Object.assign(game, { leaving: true, netMessage: VOTED_OUT() })
  if (view.value === 'game') go('online')
}

const mountMap = (map: string) => useEngine().then((e) => e.mountMap(map)).catch((err) => console.warn('[warmux] map pack:', err))

// Why a join failed, as web_socket.js tells (WxNet.refused); other errors
// come as the engine's message.
const JOIN_FAILURES: Record<string, () => string> = {
  unreachable: () => t("Can't reach the host: your network or the host's blocks direct connections between players. Try another network, or ask the server's owner to enable TURN."),
  'no-room': () => t('This game no longer exists: its host left or closed it.'),
  busy: () => t('The relay server refused to let you join this game: it may be full, or changing hosts. Try again in a moment.'),
  relay: () => t('Unable to contact the relay server %s.', network.value?.relay ?? ''),
  'no-answer': () => t('The host did not answer: it may still be loading, or its page is in the background.'),
  refused: () => t('The host is not taking new players: its game has already started, or it is full.'),
  'host-left': () => t('The host left the game.'),
  lost: () => t('The connection to the host was lost.'),
}

// A network game's connection: its errors and its end go back to the Online
// menu with a message, unless the player left or reads the results.
function onNet({ state, message }: EngineEvents['net']) {
  console.info('[warmux] net', state, message ?? '') // for the log (log.ts)
  const host = hostPlayer(), name = host?.me ? undefined : host?.name // (us already, when we resume a paused room)
  if (state === 'room-idle') { // (by our clock)
    const { lastActive, abandonAt, now } = JSON.parse(message!), skew = Date.now() - now
    return void (game.roomIdle = { lastActive: lastActive + skew, abandonAt: abandonAt && abandonAt + skew })
  }
  // Deleted or taken over (abandoned): back to the Online menu, told why
  if (state === 'room-closed') {
    Object.assign(game, { leaving: true, roomIdle: null, netMessage: t('This room was closed: it was abandoned.') })
    return void (view.value === 'game' && go('online'))
  }
  game.hostAway = state === 'host-away' ? name ?? t('The host') : ''
  if (state === 'host-away' || state === 'host-back') return
  // Out of sync: back in a moment, warped to the present (the notice stays until it plays again)
  if (state === 'resyncing') return void (game.resyncing = Date.now())
  if (state === 'migrating' && message === 'resync') {
    const playing = game.phase === 'playing' || game.phase === 'paused'
    return void Object.assign(game, { net: 'connecting', lobby: null, phase: playing ? 'lobby' : game.phase, resyncing: game.resyncing || Date.now() })
  }
  if (state === 'connected') return void (game.net = 'connected')
  if (state === 'migrating' && message === 'rejoin') return void Object.assign(game, { net: 'connecting', lobby: null }) // its host is back
  if (state === 'migrating') {
    const from = name ?? game.migration?.from ?? ''
    const heir = message === 'host', playing = game.phase === 'playing' || game.phase === 'paused'
    Object.assign(game, { migration: { from, heir, at: Date.now() }, net: 'connecting' })
    // The heir hosts the match as it runs; the others come back to it, caught up
    if (!heir || !playing) Object.assign(game, { lobby: null, phase: playing ? 'lobby' : game.phase })
    return
  }
  const wasMaster = game.lobby?.master
  game.net = 'closed'
  game.resyncing = 0
  game.lobby = null
  if (state === 'error' && network.value?.role === 'host') // (the relay refused the room: the page can't tell why)
    game.netMessage = network.value.takeover ? t('Someone else took this room over or deleted it first.')
      : t('Unable to open the room %s: a game of that name may already exist, or the relay server is unreachable.', network.value.room)
  else if (state === 'error') game.netMessage = JOIN_FAILURES[message ?? '']?.() ?? (message || t('Unable to contact the host.'))
  else if (message !== 'left' && !game.leaving && game.phase !== 'results') {
    game.netMessage = message === 'desync' ? t('The game went out of sync and could not recover.')
      : message === 'host-left' ? t('The host left the game.') : wasMaster ? t('All the other players left the game.') : t('The connection to the host was lost.')
  }
  if (view.value === 'game' && game.phase !== 'results') go('online')
}

// Back in the match after a resync: the notice goes once its warp to the present is over
watch(() => game.phase, (phase) => {
  if (phase === 'playing' && game.resyncing) setTimeout(() => game.phase === 'playing' && (game.resyncing = 0), 3000)
})

const config = () => ({ ...settings, language: language.value })
// Our own stand-in choice reaches the engine as it changes (the lobby, the pause menu); it tells the others.
watch(() => settings.aiStandIn, (on) => command({ type: 'stand-in', on }))

export function useEngine(): Promise<Engine> {
  engine ??= loadEngine(document.getElementById('canvas') as HTMLCanvasElement, onEvent).then(async (e) => {
    game.mock = e.mock
    await e.setConfig(config())
    e.command({ type: 'stand-in', on: settings.aiStandIn })
    Object.assign(live, e.catalog(), { ready: true })
    return e
  })
  engine.catch(() => (engine = null))
  return engine
}

// Our player's input is the room's activity, for the relay (server/protocol.js,
// "Activity"): told once a minute at most, and at once when the room went idle.
const ACTIVE_EVERY_MS = 60_000
let activeAt = 0
/** Our player did something (an input, "I'm here"). */
export function active(now = Date.now()) {
  if (!game.network || game.net === 'closed' || (now - activeAt < ACTIVE_EVERY_MS && !game.roomIdle)) return
  activeAt = now
  game.roomIdle = null
  engine?.then((e) => e.active()).catch(() => {})
}
for (const type of ['pointerdown', 'keydown', 'wheel']) addEventListener(type, () => active(), { capture: true, passive: true })

const MB = (bytes: number) => (bytes / 1048576).toFixed(1)

/** Starts a game; the bar counts every byte the game waits for, then the engine's loading steps. */
export async function startGame(setup: GameSetup) {
  Object.assign(game, { phase: 'loading', results: null, error: '', turn: null, replaySaved: null, progress: { label: '', value: 0, stalled: false } })
  Object.assign(game, { network: !!setup.network, lobby: null, net: setup.network ? 'connecting' : 'none', leaving: false, left: [], roster: null, joinMax: 0, migration: null, hostAway: '', away: null, alone: false, resyncing: 0, roomIdle: null })
  const stopWatching = watchDownloads(await gameFiles(setup.map), (loaded, total, stalled) => {
    bytes = { frac: total ? loaded / total : 1, label: `${MB(loaded)} / ${MB(total)} MB`, stalled }
  })
  trackLoading(false, stopWatching)
  try {
    await (await useEngine()).startGame(JSON.parse(JSON.stringify(setup)))
    prepare = now()
  } catch (err) {
    onEvent('error', { message: String(err) })
  }
}

/** The loading bar runs until the phase changes (a network game: again once
 *  its master starts it from the lobby, its downloads already done). */
function trackLoading(fromLobby: boolean, stopWatching = () => {}) {
  if (fromLobby) {
    Object.assign(game, { phase: 'loading', results: null, turn: null, replaySaved: null, migration: null, progress: { label: '', value: 0, stalled: false } })
    bytes = { frac: 1, label: '', stalled: false }
    prepare = now()
  } else prepare = 0
  steps = { at: 0, step: 0, steps: 0, label: '' }
  resetHud()
  applyPointer('')
  const ticker = setInterval(refreshProgress, 100)
  const stop = watch(() => game.phase, (p) => p !== 'loading' && (clearInterval(ticker), stopWatching(), stop()))
  refreshProgress()
}

/** Downloads what a game on `map` needs while the player is still in the menus. */
export const prepareMap = (map: string) => prefetchMap(map)

export async function command(cmd: Command) {
  if (cmd.type === 'resume') game.phase = 'playing'
  const e = await engine
  e?.command(cmd)
  if (e && cmd.type.match(/^(save|delete|set)-/)) Object.assign(live, e.catalog())
}

/** Answers the engine's question (its default choice). */
export function answer() {
  game.question = null
  command({ type: 'answer' })
}

/** The saved replays (ReplayMenu), newest first. */
export const replays = async (): Promise<ReplayFile[]> => (await useEngine()).replays()

/** A game mode as its file sets it, rules and weapons (null with the mock). */
export const gameMode = async (mode: string): Promise<ModeConfig | null> => (await useEngine()).gameMode(mode)

watch([settings, language], async () => (await engine)?.setConfig(config()), { deep: true })
