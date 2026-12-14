// Stand-in engine for UI work and tests (used when engine/warmux.js is
// missing, or with ?mock). Draws the chosen map's preview, the teams, and the
// keys and taps it receives. Every third shot (Space or tap) ends the game,
// to exercise the results screen.
import type { Command, CustomTeam, Engine, GameSetup, Listener, Lobby, MenuWeapon, Results } from './bridge'
import { art, catalog } from '../store'
import { DEFAULT_JUMPS } from '../touch/jumps'

export function createMockEngine(canvas: HTMLCanvasElement, emit: Listener): Engine {
  const ctx = canvas.getContext('2d')!
  let setup: GameSetup | null = null
  let preview: HTMLImageElement | null = null
  let flags: HTMLImageElement[] = []
  let paused = false
  let shots = 0
  let chargeStart = 0
  const keys: string[] = []
  let customTeams: CustomTeam[] = []
  let keyBindings = catalog.value?.keyBindings ?? []

  const image = (src: string) => Object.assign(new Image(), { src })

  // Space or a tap fires: hold to charge, release to shoot.
  function press(key: string) {
    if (!setup || paused) return
    keys.unshift(key)
    keys.length = Math.min(keys.length, 6)
    if (key === 'Space' || key === 'Tap') chargeStart = performance.now()
  }
  function release() {
    if (!setup || !chargeStart) return
    chargeStart = 0
    if (++shots % 3 === 0) emit('game-over', results(setup))
  }
  addEventListener('keydown', (e) => { if (!e.repeat) press(e.key === ' ' ? 'Space' : e.key) })
  addEventListener('keyup', (e) => { if (e.key === ' ') release() })
  canvas.addEventListener('pointerdown', () => press('Tap'))
  canvas.addEventListener('pointerup', release)

  // The HUD (web/hud.cpp): a fixed character and weapon, a running clock, the weapons menu.
  let menu = false
  let weapon = 'bazooka'
  const weapons = (): MenuWeapon[] => Object.keys(catalog.value?.weaponIcons ?? {}).map((id, i) => ({
    id, name: id.replace(/_/g, ' '), category: (i % 7) + 1, ammo: i % 5 === 0 ? -1 : i % 9 === 4 ? 0 : (i % 3) + 1, wait: i % 9 === 4 && i % 2 ? 2 : null,
  }))
  function hudState(s: GameSetup) {
    emit('hud', {
      shown: true, mine: true, menu, team: s.teams[0]?.id ?? 'tux', teamName: s.teams[0]?.id ?? 'Tux', player: s.teams[0]?.name ?? '',
      character: 'Chilly Willy', energy: 100, maxEnergy: 100, dead: false,
      weapon, weaponName: weapon.replace(/_/g, ' '), ammo: -1, wind: 35,
      teams: s.teams.map((t, i) => ({ id: t.id, name: t.id, energy: 400 - i * 60, max: 400, rank: i, color: '#202020', active: i === 0 })),
    })
    emit('weapons-menu', menu ? { open: true, current: weapon, usable: true, weapons: weapons() } : { open: false })
  }
  let clock = 0
  setInterval(() => { if (setup && !paused) { clock++; emit('hud-time', { turn: Math.max(0, 60 - clock), total: 60, emergency: 60 - clock <= 5, clock: `${Math.floor(clock / 60)}:${String(clock % 60).padStart(2, '0')}` }) } }, 1000)
  function mockHud(cmd: Command) {
    if (!setup) return
    if (cmd.type === 'weapons-menu' || (cmd.type === 'hud-click' && cmd.target === 'weapon')) menu = !menu
    else if (cmd.type === 'close-weapons-menu') menu = false
    else if (cmd.type === 'pick-weapon') { weapon = cmd.id; menu = false }
    else if (cmd.type === 'hud-click' && cmd.target === 'clock') { paused = true; emit('menu', { name: 'pause' }) }
    else return
    hudState(setup)
  }

  function results(s: GameSetup): Results {
    const teams = s.teams.map((t, i) => ({ id: t.id, name: catalog.value?.teams.find((c) => c.id === t.id)?.name ?? t.id, energy: i === 0 ? 40 + t.characters * 10 : 0, alive: i === 0 }))
    return { winner: teams[0]?.id ?? null, teams }
  }

  function draw() {
    requestAnimationFrame(draw)
    if (!setup) return
    const w = (canvas.width = canvas.clientWidth)
    const h = (canvas.height = canvas.clientHeight)
    ctx.fillStyle = '#2b356c'
    ctx.fillRect(0, 0, w, h)
    if (preview?.complete && preview.naturalWidth) {
      const s = Math.max(w / preview.naturalWidth, h / preview.naturalHeight)
      ctx.drawImage(preview, (w - preview.naturalWidth * s) / 2, (h - preview.naturalHeight * s) / 2, preview.naturalWidth * s, preview.naturalHeight * s)
    }
    const size = Math.min(48, w / 12)
    flags.forEach((f, i) => f.complete && ctx.drawImage(f, w / 2 - (flags.length * (size + 8)) / 2 + i * (size + 8), h * 0.55, size, size))
    ctx.font = `bold ${Math.max(14, size / 2.4)}px Ubuntu, sans-serif`
    ctx.textAlign = 'center'
    ctx.fillStyle = 'rgb(0 0 0 / 0.55)'
    ctx.fillRect(0, h * 0.18, w, size * 1.6)
    ctx.fillStyle = '#fff'
    ctx.fillText(`Mock engine — ${setup.map} · ${setup.mode}${paused ? ' · paused' : ''}`, w / 2, h * 0.18 + size)
    ctx.fillText(keys.join('  ') || 'press keys or tap', w / 2, h * 0.55 + size * 1.8)
    if (chargeStart) {
      const p = Math.min(1, (performance.now() - chargeStart) / 2000)
      ctx.fillStyle = '#ffd447'
      ctx.fillRect(w * 0.3, h * 0.55 + size * 2.3, w * 0.4 * p, size / 4)
    }
  }
  requestAnimationFrame(draw)

  // A network lobby with one remote player (web/lobby.cpp): chat, teams, ready/start.
  let lobby: Lobby | null = null
  function openLobby(s: GameSetup) {
    const teams = catalog.value?.teams ?? []
    const master = s.network!.role === 'host'
    const me = s.network!.nickname || 'me'
    lobby = {
      master, server: master, waiting: false, mode: s.mode, rules: { ...catalog.value!.gameModes[0], ...s.rules, weapons: [] }, room: { wait: true, timeout: 0, ai: false }, maxTeams: 7, map: s.map === 'random' ? catalog.value?.maps[0]?.id ?? '' : s.map,
      maps: catalog.value?.maps.map((m) => m.id) ?? [], choices: teams.map((t) => t.id),
      teams: [{ id: teams[0]?.id ?? '', name: teams[0]?.name ?? '', player: me, group: 0, characters: 6, ai: 'none', local: true },
        { id: teams[1]?.id ?? '', name: teams[1]?.name ?? '', player: 'Friend', group: 1, characters: 6, ai: 'none', local: false }],
      players: [{ id: 1, name: me, ready: false, master, me: true, teams: [teams[0]?.id ?? ''] },
        { id: 2, name: 'Friend', ready: master, master: !master, me: false, teams: [teams[1]?.id ?? ''] }],
      chat: [{ text: 'Friend just connected', color: '#ff0000' }],
    }
    setTimeout(() => { emit('net', { state: 'connected' }); emit('lobby', structuredClone(lobby!)) }, 300)
  }
  function lobbyCommand(cmd: Command) {
    const l = lobby!
    if (cmd.type === 'lobby-chat') l.chat.push({ text: `${l.players[0].name}> ${cmd.text}`, color: '#ffffff' })
    if (cmd.type === 'lobby-map' && l.master) l.map = cmd.id
    if (cmd.type === 'lobby-rules' && l.master) Object.assign(l, { mode: cmd.mode, rules: { ...l.rules, ...cmd.rules, weapons: [] }, room: cmd.room ?? l.room })
    if (cmd.type === 'lobby-team') {
      const t = l.teams.find((t) => t.id === cmd.team && t.local)
      if (t) Object.assign(t, { group: cmd.group ?? t.group, characters: cmd.characters ?? t.characters, player: cmd.player || t.player },
        cmd.id ? { id: cmd.id, name: catalog.value?.teams.find((c) => c.id === cmd.id)?.name ?? cmd.id } : {})
    }
    if (cmd.type === 'lobby-leave') {
      lobby = null
      emit('net', { state: 'disconnected', message: 'left' })
      return emit('quit', undefined)
    }
    if (cmd.type === 'lobby-ready') {
      if (!l.master) { l.waiting = true; l.players[0].ready = true; emit('lobby', structuredClone(l)) }
      return void setTimeout(() => { lobby = null; engine.startGame({ ...setup!, network: undefined }) }, l.master ? 0 : 1500)
    }
    emit('lobby', structuredClone(l))
  }

  const engine: Engine = {
    mock: true,
    mountMap: async () => {},
    active() {},
    setConfig: () => {},
    startGame(s) {
      setup = s
      if (s.network && !lobby) return openLobby(s)
      lobby = null
      shots = 0
      keys.length = 0
      paused = false
      const c = catalog.value
      preview = image(c?.maps.find((m) => m.id === s.map)?.preview ?? art('map/random_map.jpg'))
      flags = s.teams.flatMap((t) => c?.teams.find((ct) => ct.id === t.id)?.flag ?? []).map(image)
      // The engine's loading steps, simulated so the loading screen is visible.
      const labels = ['Maps', 'Weapons', 'Teams', 'Sounds']
      let step = 0
      const tick = setInterval(() => {
        if (++step > labels.length) {
          clearInterval(tick)
          emit('game-started', undefined)
          emit('turn', { mine: true, weapon: 'bazooka', menu: false, bar: [0, 0], facing: 1, aim: [-90, 60, -45], fuse: null, flying: false, charge: true, jumps: DEFAULT_JUMPS })
          hudState(s)
          return
        }
        emit('loading', { step, steps: labels.length, label: labels[step - 1] })
      }, 150)
    },
    catalog: () => ({ gameModes: catalog.value?.gameModes.map((m) => m.id) ?? [], customTeams: [...customTeams], keys: keyBindings }),
    gameMode: () => null,
    replays: () => [],
    snapshot: async () => null, // nothing recorded
    frame: () => new Promise((resolve) => requestAnimationFrame(() => resolve())),
    seek: async () => 0,
    command(cmd) {
      if (cmd.type === 'pause' || cmd.type === 'resume') paused = cmd.type === 'pause'
      if (cmd.type === 'pause') emit('menu', { name: 'pause' })
      if (cmd.type === 'save-team' || cmd.type === 'delete-team') {
        const old = cmd.type === 'save-team' ? cmd.previous : cmd.name
        customTeams = customTeams.filter((t) => t.name !== old)
        if (cmd.type === 'save-team') customTeams.push({ name: cmd.name, characters: cmd.characters })
      }
      if (cmd.type === 'set-keys') keyBindings = cmd.keys
      if (cmd.type === 'key') cmd.pressed ? press(cmd.action === 'shoot' ? 'Space' : cmd.action) : cmd.action === 'shoot' && release()
      if (cmd.type === 'weapons-menu' || cmd.type === 'wheel' || cmd.type === 'cycle-weapon') press(cmd.type)
      if (cmd.type === 'quit') { setup = null; if (lobby) emit('net', { state: 'disconnected', message: 'left' }); lobby = null; emit('quit', undefined) }
      if (lobby && cmd.type.startsWith('lobby-')) lobbyCommand(cmd)
      if (cmd.type === 'vote') emit('vote', { voter: 1, kind: cmd.kind, target: cmd.target })
      mockHud(cmd)
    },
  }
  return engine
}
